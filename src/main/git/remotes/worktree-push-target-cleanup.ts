// Prune unused fork remotes after removal; reconciliation reuses these ownership and usage predicates.

import type { OptionalStorePartsPick } from '../../persistence/loading-store/store-parts'
import { isQuietGitControlFlowExit } from '../command-runner/host-routing/git-command-resolution'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorktreePushTargetRow } from '../../persistence/loading-store/worktree-metadata/worktree-host-meta-projection'
import type { Store } from '../../persistence/loading-store/store'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { GitPushTarget } from '#shared/worktree/types'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { parseRemoteProjectRefCandidate } from '../../gitlab/projects/project-ref-parser'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { iterateProcessOutputLines } from '#shared/process-observation/process-output-field-scanner'

export type GitRemoteExec = (
  args: string[],
  cwd: string,
  canDispatch?: () => boolean
) => Promise<{ stdout: string; stderr?: string }>
export type WorktreePushTargetStore = Pick<Store, 'getAllWorktreeMeta'> &
  Partial<Pick<Store, 'setWorktreeMeta' | 'getRepos' | 'getAllWorktreeMetaForHost'>> &
  OptionalStorePartsPick<{ metadata: 'getWorktreePushTargetAliases' }>

export function sameGitHubRemoteUrl(left: string, right: string): boolean {
  if (left === right) {
    return true
  }
  const parsedLeft = parseGitHubRemoteIdentity(left)
  const parsedRight = parseGitHubRemoteIdentity(right)
  if (parsedLeft || parsedRight) {
    return Boolean(
      parsedLeft &&
      parsedRight &&
      githubRepoIdentityKey(parsedLeft) === githubRepoIdentityKey(parsedRight)
    )
  }
  // GitLab projects in subgroups.
  const [projectLeft, projectRight] = [left, right].map((url) => {
    const project = parseRemoteProjectRefCandidate(url)
    return project && `${project.host}/${project.path}`.toLowerCase()
  })
  return Boolean(projectLeft) && projectLeft === projectRight
}

export function referencesPushTargetRemote(
  other: GitPushTarget,
  target: Pick<GitPushTarget, 'remoteName' | 'remoteUrl'>
): boolean {
  return (
    other.remoteName === target.remoteName ||
    (typeof other.remoteUrl === 'string' &&
      typeof target.remoteUrl === 'string' &&
      sameGitHubRemoteUrl(other.remoteUrl, target.remoteUrl))
  )
}

export function listRepoPushTargets(
  store: WorktreePushTargetStore,
  repoId: string,
  hostId: ExecutionHostId
): WorktreePushTargetRow[] {
  const all = store.getAllWorktreeMeta()
  const found = store.parts?.metadata?.getWorktreePushTargetAliases?.(hostId, repoId) ?? []
  if (!store.parts?.metadata?.getWorktreePushTargetAliases && store.getAllWorktreeMetaForHost) {
    const scoped = store.getAllWorktreeMetaForHost(hostId, repoId)
    for (const [worktreeId, meta] of Object.entries(scoped)) {
      if (
        meta.pushTarget &&
        meta !== all[worktreeId] &&
        getRepoIdFromWorktreeId(worktreeId) === repoId &&
        (!meta.hostId || meta.hostId === hostId)
      ) {
        found.push({ worktreeId, meta, alias: true })
      }
    }
  }
  for (const worktreeId in all) {
    const meta = all[worktreeId]
    if (
      meta?.pushTarget &&
      Object.hasOwn(all, worktreeId) &&
      getRepoIdFromWorktreeId(worktreeId) === repoId
    ) {
      found.push({ worktreeId, meta })
    }
  }
  return found
}

type BranchRemoteConfigEntry = { branchName: string; value: string }

export async function listBranchRemoteConfig(
  execGit: GitRemoteExec,
  repoPath: string
): Promise<BranchRemoteConfigEntry[]> {
  let stdout: string
  try {
    ;({ stdout } = await execGit(
      ['config', '--get-regexp', '^branch\\..*\\.(remote|pushRemote)$'],
      repoPath
    ))
  } catch (error) {
    // An empty match exits 1. Other failures cannot establish that a remote is unused.
    if (isQuietGitControlFlowExit(error)) {
      return []
    }
    throw error
  }
  const entries: BranchRemoteConfigEntry[] = []
  // Avoid line-array allocation for potentially large Git config output.
  for (const line of iterateProcessOutputLines(stdout)) {
    const parsed = parseBranchRemoteConfigLine(line)
    if (parsed) {
      entries.push(parsed)
    }
  }
  return entries
}

export async function hasBranchConfigUsingRemote(
  execGit: GitRemoteExec,
  repoPath: string,
  target: Pick<GitPushTarget, 'remoteName' | 'remoteUrl'>,
  options: { requireExistingBranch?: boolean } = {}
): Promise<boolean> {
  const branchNames = (await listBranchRemoteConfig(execGit, repoPath))
    .filter(({ value }) => value === target.remoteName || value === target.remoteUrl)
    .map(({ branchName }) => branchName)
  if (branchNames.length === 0) {
    return false
  }
  if (!options.requireExistingBranch) {
    return true
  }
  return branchesExist(execGit, repoPath, branchNames)
}

async function branchesExist(
  execGit: GitRemoteExec,
  repoPath: string,
  branchNames: string[]
): Promise<boolean> {
  const { stdout } = await execGit(
    // :short prints `heads/<b>` when a tag shares the name; lstrip keeps the bare branch name.
    ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'],
    repoPath
  )
  const existingBranches = new Set(iterateProcessOutputLines(stdout))
  return branchNames.some((branchName) => existingBranches.has(branchName))
}

function parseBranchRemoteConfigLine(line: string): BranchRemoteConfigEntry | null {
  let index = 0
  while (index < line.length && isBranchConfigSeparator(line.charCodeAt(index))) {
    index += 1
  }
  const keyStart = index
  while (index < line.length && !isBranchConfigSeparator(line.charCodeAt(index))) {
    index += 1
  }
  const key = line.slice(keyStart, index)
  while (index < line.length && isBranchConfigSeparator(line.charCodeAt(index))) {
    index += 1
  }
  if (index >= line.length) {
    return null
  }

  const valueStart = index
  let valueEnd = line.length
  while (valueEnd > valueStart && isBranchConfigSeparator(line.charCodeAt(valueEnd - 1))) {
    valueEnd -= 1
  }
  if (valueStart >= valueEnd) {
    return null
  }
  const branchName = extractBranchNameFromConfigKey(key)
  return branchName ? { branchName, value: line.slice(valueStart, valueEnd) } : null
}

// Branch names can contain dots; strip only the known remote/pushRemote suffix.
function extractBranchNameFromConfigKey(key: string): string | null {
  const prefix = 'branch.'
  if (!key.startsWith(prefix)) {
    return null
  }
  const rest = key.slice(prefix.length)
  const lastDot = rest.lastIndexOf('.')
  if (lastDot <= 0) {
    return null
  }
  // Git prints variable names lowercased (`pushremote`); the branch subsection keeps its case.
  const suffix = rest.slice(lastDot + 1)
  if (suffix !== 'remote' && suffix !== 'pushremote') {
    return null
  }
  return rest.slice(0, lastDot)
}

function isBranchConfigSeparator(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13)
}

// Deferred materialization may omit store flags; read the repo-local Orca-created marker too.
export async function remoteHasOrcaProvenance(
  execGit: GitRemoteExec,
  repoPath: string,
  remoteName: string
): Promise<boolean> {
  try {
    const { stdout } = await execGit(
      ['config', '--local', '--get', `remote.${remoteName}.orca-created`],
      repoPath
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

export async function removeUnusedRemote(
  execGit: GitRemoteExec,
  repoPath: string,
  name: string,
  unused: () => boolean
): Promise<boolean> {
  if (!unused()) {
    return false
  }
  const { stdout } = await execGit(
    ['config', '--get', '--default', '', 'remote.pushDefault'],
    repoPath
  )
  if (stdout.trim() === name) {
    return false
  }
  try {
    // A new owner may register while Git admission or the spawn worker is pending.
    await execGit(['remote', 'remove', name], repoPath, unused)
    return true
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return false
    }
    throw error
  }
}

export async function cleanupUnusedWorktreePushTargetRemoteWithExec(
  repoPath: string,
  removedWorktreeId: string,
  removed: Pick<WorktreeMeta, 'instanceId' | 'pushTarget'> | undefined,
  store: WorktreePushTargetStore,
  execGit: GitRemoteExec,
  preservedBranchHostId?: ExecutionHostId
): Promise<void> {
  const target = removed?.pushTarget
  if (
    !removed ||
    !target?.remoteUrl ||
    target.remoteName === 'origin' ||
    target.remoteName === 'upstream'
  ) {
    return
  }
  const hostId = preservedBranchHostId ?? LOCAL_EXECUTION_HOST_ID
  const repoId = getRepoIdFromWorktreeId(removedWorktreeId)
  // Only the original checkout can ignore its own push target. A deferred retry has no exemption.
  const claimed = () =>
    listRepoPushTargets(store, repoId, hostId).some(({ worktreeId, meta }) => {
      if (worktreeId === removedWorktreeId) {
        if (meta.hostId && meta.hostId !== hostId) {
          return false
        }
        if (
          !preservedBranchHostId &&
          (removed.instanceId
            ? meta.instanceId === removed.instanceId
            : !meta.instanceId && meta.pushTarget === target)
        ) {
          return false
        }
      }
      return meta.pushTarget && referencesPushTargetRemote(meta.pushTarget, target)
    })
  if (claimed()) {
    return
  }
  if (
    !target.remoteCreated &&
    !(await remoteHasOrcaProvenance(execGit, repoPath, target.remoteName))
  ) {
    return
  }
  if (await hasBranchConfigUsingRemote(execGit, repoPath, target)) {
    return
  }

  let configuredRemoteUrl: string
  try {
    configuredRemoteUrl = (
      await execGit(['remote', 'get-url', target.remoteName], repoPath)
    ).stdout.trim()
  } catch {
    return
  }
  if (sameGitHubRemoteUrl(configuredRemoteUrl, target.remoteUrl)) {
    await removeUnusedRemote(execGit, repoPath, target.remoteName, () => !claimed())
  }
}
