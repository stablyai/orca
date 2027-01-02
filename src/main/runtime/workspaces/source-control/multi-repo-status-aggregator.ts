import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { capGitStatusEntries } from '#shared/git/status/git-status-limit'
import { GIT_DISABLE_FSMONITOR_CONFIG_ARGS } from '#shared/git/compatibility/git-background-fsmonitor-args'
import { windowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { gitOptionalLocksDisabledEnv } from '../../../git/command-runner/git-environment/git-process-env'
import { readHeadAndIndexStampForGitDir } from '../../../git/source-control/input-stamps/worktree-diff-stamp'
import { readBranchNamedDetached, resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import type {
  DiscoveredGitRepoRoot,
  MultiRepoFileChange,
  MultiRepoRepositoryStatus,
  MultiRepoStatusSelection,
  MultiRepoWorkspaceStatusSnapshot
} from '../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import {
  discoverNestedGitRoots,
  resolveNestedGitRoots,
  type NestedGitDiscoveryOptions
} from './nested-git-root-discovery'
import { isCanonicalPathContained } from '../task-folder/task-folder-symlink'
import { assertStatusMemberCheckout } from './status-member-checkout'

export type CollectMultiRepoStatusOptions = MultiRepoStatusSelection & {
  workspaceRoot: string
  explicitMembers?: readonly TaskFolderMemberCheckout[]
  discoveryOptions?: NestedGitDiscoveryOptions
  /** Read-only overviews need no per-file signatures for a later commit or push. */
  includeStatusTokens?: boolean
  /** Set false when explicitMembers alone should be inspected without filesystem scanning. */
  discoverNested?: boolean
  /** Members the caller found in a blocked WSL distro, by memberId: reported, never touched. */
  refusedMembers?: ReadonlyMap<string, Error>
}

type StatusCandidate = DiscoveredGitRepoRoot & {
  refusal?: Error
  member?: TaskFolderMemberCheckout
}

const MAX_STATUS_CONCURRENCY = 4

function parsePorcelainV2Status(stdout: string) {
  let branch: string | null = null
  let headOid: string | undefined
  let upstream: string | null = null
  let ahead: number | undefined
  let behind = 0
  const changes: MultiRepoFileChange[] = []

  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) {
      continue
    }
    if (token.startsWith('# branch.oid ')) {
      const oid = token.slice('# branch.oid '.length)
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) {
        headOid = oid
      }
      continue
    }
    if (token.startsWith('# branch.head ')) {
      const value = token.slice('# branch.head '.length).trim()
      branch = value === '(detached)' ? null : value
      continue
    }
    if (token.startsWith('# branch.upstream ')) {
      upstream = token.slice('# branch.upstream '.length).trim() || null
      continue
    }
    if (token.startsWith('# branch.ab ')) {
      const match = token.slice('# branch.ab '.length).match(/^\+(\d+)\s+-(\d+)/)
      if (match) {
        ahead = Number(match[1])
        behind = Number(match[2])
      }
      continue
    }
    if (token.startsWith('? ')) {
      changes.push({
        path: token.slice(2),
        indexStatus: '?',
        worktreeStatus: '?',
        staged: false,
        unstaged: true,
        untracked: true
      })
      continue
    }
    if (token.startsWith('1 ') || token.startsWith('2 ') || token.startsWith('u ')) {
      const xy = token.slice(2, 4)
      const indexStatus = xy[0] ?? '.'
      const worktreeStatus = xy[1] ?? '.'
      const parts = token.split(' ')
      const filePath = token.startsWith('1 ')
        ? parts.slice(8).join(' ')
        : token.startsWith('2 ')
          ? parts.slice(9).join(' ')
          : parts.slice(10).join(' ')
      // Rename/copy entries ('2 ') emit the original path as the next NUL-delimited token.
      const oldPath = token.startsWith('2 ') ? tokens[++i] : undefined
      if (filePath) {
        changes.push({
          path: filePath,
          ...(oldPath ? { oldPath } : {}),
          ...(token.startsWith('u ') ? { unmerged: true } : {}),
          indexStatus,
          worktreeStatus,
          staged: indexStatus !== '.',
          unstaged: worktreeStatus !== '.',
          untracked: false
        })
      }
    }
  }

  const comparison = upstream ? { upstreamCompared: ahead !== undefined } : {}
  return { branch, headOid, upstream, ...comparison, ahead: ahead ?? 0, behind, changes }
}

async function statusToken(
  root: string,
  porcelain: string,
  changes: MultiRepoFileChange[]
): Promise<string> {
  const hash = createHash('sha256').update(root).update('\0').update(porcelain)
  // Porcelain captures HEAD and index blobs but omits content-only edits to already dirty files.
  const unstaged = changes.filter((change) => change.unstaged)
  for (let i = 0; i < unstaged.length; i += 16) {
    const signatures = await Promise.all(
      unstaged.slice(i, i + 16).map(async (change) => {
        try {
          const stat = await fs.lstat(path.join(root, change.path), { bigint: true })
          if (
            stat.isDirectory() &&
            (await fs
              .lstat(path.join(root, change.path, '.git'))
              .catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') {
                  return null
                }
                throw error
              }))
          ) {
            // An already modified gitlink keeps the same porcelain and directory times across commits.
            const head = await runProcess({
              program: 'git',
              args: [...windowsLongPathGitArgs(root), 'rev-parse', '--verify', 'HEAD'],
              cwd: path.join(root, change.path),
              env: { ...process.env, GIT_CEILING_DIRECTORIES: root }
            })
            if (head.code !== 0 || head.stdoutTruncated) {
              throw new Error(`Could not verify the nested checkout at ${change.path}`)
            }
            return head.stdout.trim()
          }
          return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
        } catch (error) {
          if (
            error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'ENOTDIR')
          ) {
            return 'missing'
          }
          throw error
        }
      })
    )
    hash.update(signatures.join('\0')).update('\0')
  }
  return hash.digest('hex')
}

function failedRepoStatus(root: DiscoveredGitRepoRoot, error: unknown): MultiRepoRepositoryStatus {
  return {
    rootPath: root.rootPath,
    relativePath: root.relativePath,
    displayName: root.displayName,
    ...(root.memberId ? { memberId: root.memberId } : {}),
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: [],
    error: errorMessage(error)
  }
}

/** Null when the repository is still in the state `unlessGitState` names. */
async function queryRepoStatus(
  root: StatusCandidate,
  ceilingDir: string,
  { includeStatusTokens = true, discoveryOptions, statusLimit = 0 }: CollectMultiRepoStatusOptions,
  unlessGitState: string | undefined
): Promise<MultiRepoRepositoryStatus | null> {
  try {
    // A status poll is no user act: a member in a stopped WSL distro reports it, untouched.
    await assertWslUncPathRunning(root.rootPath)
    if (root.member) {
      await assertStatusMemberCheckout(
        root.member,
        includeStatusTokens ? undefined : (discoveryOptions?.authorizedRoots ?? [])
      )
    }
    // Read before the status, so a commit during it shows as a change next time.
    const gitState = (await readHeadAndIndexStampForGitDir(await resolveGitDir(root.rootPath)))
      ?.value
    if (gitState !== undefined && gitState === unlessGitState) {
      return null
    }
    const result = await runProcess({
      program: 'git',
      args: [
        ...windowsLongPathGitArgs(root.rootPath),
        ...(includeStatusTokens ? [] : GIT_DISABLE_FSMONITOR_CONFIG_ARGS),
        'status',
        '--porcelain=v2',
        '--branch',
        '-uall',
        '-z'
      ],
      cwd: root.rootPath,
      // Read-only polls must not take index.lock while a commit's `git add` runs.
      env: gitOptionalLocksDisabledEnv({ ...process.env, GIT_CEILING_DIRECTORIES: ceilingDir })
    })
    if (result.code !== 0) {
      return failedRepoStatus(
        root,
        result.stderr.trim() || `git status exited with code ${result.code}`
      )
    }
    if (result.stdoutTruncated) {
      return {
        ...failedRepoStatus(
          root,
          'Git status was truncated. Reduce the change set and refresh before reviewing.'
        ),
        didHitLimit: true
      }
    }
    const { changes: everyChange, ...parsed } = parsePorcelainV2Status(result.stdout)
    const {
      entries: changes,
      didHitLimit,
      statusLength
    } = capGitStatusEntries(everyChange, statusLimit)
    parsed.branch ??= await readBranchNamedDetached(root.rootPath)
    return {
      rootPath: root.rootPath,
      relativePath: root.relativePath,
      displayName: root.displayName,
      ...(root.memberId ? { memberId: root.memberId } : {}),
      // A capped list is no proof for a review, so it skips the cost per changed file and nested checkout.
      ...(includeStatusTokens
        ? {
            statusToken: await statusToken(
              root.rootPath,
              result.stdout,
              statusLimit > 0 ? [] : changes
            )
          }
        : {}),
      gitState,
      ...parsed,
      changes,
      ...(didHitLimit ? { didHitLimit, statusLength } : {})
    }
  } catch (error) {
    return failedRepoStatus(root, error)
  }
}

async function safeRealpath(targetPath: string): Promise<string> {
  // Resolving a path in a stopped WSL distro over 9P would start it.
  if (await blockedWslDistroForPath(targetPath)) {
    return targetPath
  }
  try {
    return await fs.realpath(targetPath)
  } catch {
    return targetPath
  }
}

/** Collect grouped per-repo Git status across explicit TaskFolder members and/or discovered nested repos. */
export async function collectMultiRepoWorkspaceStatus(
  options: CollectMultiRepoStatusOptions
): Promise<MultiRepoWorkspaceStatusSnapshot> {
  const candidates: StatusCandidate[] = []
  const seenRealPaths = new Set<string>()
  const only =
    options.onlyRepositories &&
    new Map(options.onlyRepositories.map((repo) => [repo.rootPath, repo.unlessGitState]))
  const skipped = new Set(options.skipRootPaths)
  const memberPaths = new Set(options.explicitMembers?.map((member) => member.checkoutPath))

  for (const member of options.explicitMembers ?? []) {
    if (member.kind !== 'git') {
      continue
    }
    // The caller's verdict holds even if the distro starts mid-poll: a poll never asks twice.
    const refusal = options.refusedMembers?.get(member.memberId)
    const real = refusal ? member.checkoutPath : await safeRealpath(member.checkoutPath)
    if (seenRealPaths.has(real)) {
      continue
    }
    seenRealPaths.add(real)
    if (only && !only.has(member.checkoutPath)) {
      continue
    }
    candidates.push({
      member,
      rootPath: member.checkoutPath,
      relativePath: member.relativePath,
      displayName: member.displayName,
      isWorktreeOrSubmodule: true,
      memberId: member.memberId,
      ...(refusal ? { refusal } : {})
    })
  }

  if (options.discoverNested !== false) {
    const discovered = only
      ? await resolveNestedGitRoots(
          options.workspaceRoot,
          // The loop above handled the members; one it refused must stay untouched here too.
          [...only.keys()].filter((rootPath) => !memberPaths.has(rootPath)),
          options.discoveryOptions,
          options.unnamedCount
        )
      : await discoverNestedGitRoots(options.workspaceRoot, options.discoveryOptions)
    for (const root of discovered) {
      const real = await safeRealpath(root.rootPath)
      if (seenRealPaths.has(real)) {
        continue
      }
      seenRealPaths.add(real)
      candidates.push(root)
    }
  }

  const canonicalWorkspaceRoot = await safeRealpath(options.workspaceRoot)
  const discoveredCeilingDir = path.dirname(canonicalWorkspaceRoot)

  const readCandidate = async (
    candidate: StatusCandidate,
    unlessGitState?: string
  ): Promise<MultiRepoRepositoryStatus | null> => {
    if (candidate.refusal) {
      return failedRepoStatus(candidate, candidate.refusal)
    }
    const ceilingDir = candidate.memberId
      ? path.dirname(await safeRealpath(candidate.rootPath))
      : discoveredCeilingDir
    return queryRepoStatus(candidate, ceilingDir, options, unlessGitState)
  }

  const repositories: MultiRepoRepositoryStatus[] = []
  const unchanged: StatusCandidate[] = []
  const read = candidates.filter((candidate) => !skipped.has(candidate.rootPath))
  for (let i = 0; i < read.length; i += MAX_STATUS_CONCURRENCY) {
    const batch = read.slice(i, i + MAX_STATUS_CONCURRENCY)
    const batchResults = await Promise.all(
      batch.map((candidate) => readCandidate(candidate, only?.get(candidate.rootPath)))
    )
    repositories.push(...batchResults.filter((result) => result !== null))
    unchanged.push(...batch.filter((_, index) => batchResults[index] === null))
  }

  // A commit in a nested checkout changes the status of the repositories around it, not their git state.
  const movedRoots = repositories.map((repo) => repo.rootPath)
  const unchangedRootPaths: string[] = []
  for (const candidate of unchanged) {
    const holdsMoved = movedRoots.some((root) => isCanonicalPathContained(root, candidate.rootPath))
    const status = holdsMoved ? await readCandidate(candidate) : null
    if (status) {
      repositories.push(status)
    } else {
      unchangedRootPaths.push(candidate.rootPath)
    }
  }

  const totalChangedFiles = repositories.reduce(
    (sum, repo) => sum + (repo.statusLength ?? repo.changes.length),
    0
  )
  return {
    workspaceRoot: options.workspaceRoot,
    repositories,
    totalChangedFiles,
    ...(unchangedRootPaths.length > 0 ? { unchangedRootPaths } : {}),
    scannedAt: Date.now()
  }
}
