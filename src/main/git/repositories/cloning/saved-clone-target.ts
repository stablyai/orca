import { access } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { cloneKey } from '../../../../shared/git/remotes/git-remote-identity'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { runGitProbeOnHost } from '../../../workspaces/catalog/repo-git-remote-identity'

type GitProbe = (args: string[]) => Promise<string>

/** Read failures stay distinct from Git proving an unborn HEAD. */
function probeIn(repoPath: string, hostId: ExecutionHostId, signal?: AbortSignal): GitProbe {
  return async (args) => {
    if (signal?.aborted) {
      throw new Error('Clone aborted')
    }
    const result = await runGitProbeOnHost(args, repoPath, hostId, { signal })
    if (!result) {
      throw new Error('Clone target host is unavailable')
    }
    return result.stdout
  }
}

/** Empty first line proves top level; subfolders print ../ and bare repos supply no cdup record. */
function isCheckoutTopLevel(cdupStdout: string | null): boolean {
  return cdupStdout !== null && cdupStdout.split(/\r?\n/)[0] === ''
}

async function isFinishedCheckout(
  probe: GitProbe
): Promise<{ unbornBranch: string | null } | null> {
  try {
    const settled = await probe(['rev-parse', '--show-cdup', '--verify', '--quiet', 'HEAD'])
    return isCheckoutTopLevel(settled) ? { unbornBranch: null } : null
  } catch (error) {
    // The same quiet missing-ref exit applies to rev-parse; transport faults must stop here.
    if (!isShowRefNoMatchError(error)) {
      throw error
    }
  }
  if (!isCheckoutTopLevel(await probe(['rev-parse', '--show-cdup']))) {
    return null
  }
  const head = (await probe(['symbolic-ref', 'HEAD'])).trim()
  return head.startsWith('refs/heads/') ? { unbornBranch: head.slice('refs/heads/'.length) } : null
}

async function hasTrackingPair(probe: GitProbe, unbornBranch: string): Promise<boolean> {
  const branchKey = `branch.${unbornBranch}`
  const escapedKey = branchKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const config = await probe(['config', '--get-regexp', `^${escapedKey}\\.(remote|merge)$`])
  const entries = config.trimEnd().split(/\r?\n/)
  // Git 2.25 writes this tracking pair only after an empty clone is known to have finished.
  return (
    entries.length === 2 &&
    entries.includes(`${branchKey}.remote origin`) &&
    entries.includes(`${branchKey}.merge refs/heads/${unbornBranch}`)
  )
}

async function finishedOrigin(probe: GitProbe): Promise<string | null> {
  const checkout = await isFinishedCheckout(probe)
  if (
    !checkout ||
    (checkout.unbornBranch !== null && !(await hasTrackingPair(probe, checkout.unbornBranch)))
  ) {
    return null
  }
  const url = (await probe(['remote', 'get-url', '--all', 'origin'])).trim()
  return url && !url.includes('\n') ? url : null
}

// Clone creates missing destination directories only after checking for saved projects.
async function existingDestination(path: string): Promise<string> {
  try {
    await access(path)
    return path
  } catch (error) {
    const parent = dirname(path)
    if (
      parent === path ||
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    ) {
      throw error
    }
    return existingDestination(parent)
  }
}

/** Reuse finished saved clones, allow same-repo reclones, and reject mismatches; findSaved must match host and path. */
export async function reuseSavedCloneTarget(
  findSaved: () => Repo | undefined,
  url: string,
  hostId: ExecutionHostId,
  signal?: AbortSignal
): Promise<Repo | null> {
  const saved = findSaved()
  if (!saved || isFolderRepo(saved)) {
    return null
  }
  const probe = probeIn(saved.path, hostId, signal)
  const origin = await finishedOrigin(probe).catch(() => null)
  const destination = dirname(saved.path)
  // Git treats bare names like "origin" as remotes. Clone reads local paths from the destination.
  let requested: string
  if (cloneKey(url)) {
    const cwd =
      origin || hostId !== LOCAL_EXECUTION_HOST_ID
        ? destination
        : await existingDestination(destination)
    // Expand insteadOf without contacting the server, using the same host Git as clone.
    const result = await runGitProbeOnHost(['ls-remote', '--get-url', '--', url], cwd, hostId, {
      signal,
      hostGit: true
    }).catch(() => null)
    requested = result?.stdout.trim() ?? ''
  } else {
    requested = url.includes('://') ? url : resolve(destination, url)
  }
  if (signal?.aborted) {
    throw new Error('Clone aborted')
  }
  const requestedKey = cloneKey(requested)
  if (origin && (requestedKey ? cloneKey(origin) === requestedKey : origin === requested)) {
    const current = findSaved()
    // Recheck identity after Git I/O; clone itself refuses any remaining nonempty folder.
    return current?.id === saved.id ? current : null
  }
  // Only origin names this project's own repo; upstream metadata and avatars may identify its source fork.
  const storedOrigin =
    saved.gitRemoteIdentity?.remoteName === 'origin' ? saved.gitRemoteIdentity : null
  // Keep settings when the same repository needs its missing folder recreated.
  if (requestedKey && storedOrigin && cloneKey(storedOrigin.remoteUrl) === requestedKey) {
    return null
  }
  throw new Error(
    `"${saved.displayName}" is already an Orca project at ${saved.path}, and Orca couldn't confirm that folder is a clone of this URL: ${
      storedOrigin
        ? 'Orca has that project recorded as a different repository'
        : 'Orca has no record of which repository that project holds, so it cannot tell whether the folder is missing or holds something else'
    }. Clone into a different folder name, or remove the project from Orca.`
  )
}
