import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { gitOptionalLocksDisabledEnv } from '../../../git/command-runner/git-environment/git-process-env'
import type {
  DiscoveredGitRepoRoot,
  MultiRepoFileChange,
  MultiRepoRepositoryStatus,
  MultiRepoWorkspaceStatusSnapshot
} from '../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { discoverNestedGitRoots, type NestedGitDiscoveryOptions } from './nested-git-root-discovery'

export type CollectMultiRepoStatusOptions = {
  workspaceRoot: string
  explicitMembers?: readonly TaskFolderMemberCheckout[]
  discoveryOptions?: NestedGitDiscoveryOptions
  /** Set false when explicitMembers alone should be inspected without filesystem scanning. */
  discoverNested?: boolean
  /** Members the caller found in a blocked WSL distro, by memberId: reported, never touched (E9). */
  refusedMembers?: ReadonlyMap<string, Error>
}

type StatusCandidate = DiscoveredGitRepoRoot & { refusal?: Error }

const MAX_STATUS_CONCURRENCY = 4

function parsePorcelainV2Status(stdout: string): {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  changes: MultiRepoFileChange[]
} {
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const changes: MultiRepoFileChange[] = []

  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) {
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

  return { branch, upstream, ahead, behind, changes }
}

async function statusToken(
  root: string,
  porcelain: string,
  changes: MultiRepoFileChange[]
): Promise<string> {
  const hash = createHash('sha256').update(root).update('\0').update(porcelain)
  // Porcelain captures HEAD and index blobs but omits content-only edits to already dirty files.
  let hasStaged = false
  const unstaged = changes.filter((change) => {
    hasStaged ||= change.staged
    return change.unstaged
  })
  // A staged-only commit needs the exact branch and index, independent of working file timestamps.
  const porcelainToken = hasStaged && unstaged.length ? hash.copy().digest('hex') : undefined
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
  const fullToken = hash.digest('hex')
  return porcelainToken ? `${fullToken}:${porcelainToken}` : fullToken
}

const mixedStatusToken = /^[a-f0-9]{64}:([a-f0-9]{64})$/

export function matchesReviewedIndex(current: string, expected: string): boolean {
  const index = mixedStatusToken.exec(current)?.[1]
  return index !== undefined && index === mixedStatusToken.exec(expected)?.[1]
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
    error: error instanceof Error ? error.message : String(error)
  }
}

async function queryRepoStatus(
  root: DiscoveredGitRepoRoot,
  ceilingDir?: string
): Promise<MultiRepoRepositoryStatus> {
  try {
    // A status poll is no user act: a member in a stopped WSL distro reports it, untouched (E9).
    await assertWslUncPathRunning(root.rootPath)
    if (root.memberId) {
      const [dir, marker] = await Promise.all([
        fs.lstat(root.rootPath),
        fs.lstat(path.join(root.rootPath, '.git'))
      ])
      if (!dir.isDirectory() || (!marker.isFile() && !marker.isDirectory())) {
        throw new Error('The member checkout is unavailable.')
      }
    }
    const result = await runProcess({
      program: 'git',
      args: [
        ...windowsLongPathGitArgs(root.rootPath),
        'status',
        '--porcelain=v2',
        '--branch',
        '-uall',
        '-z'
      ],
      cwd: root.rootPath,
      // Read-only polls must not take index.lock while a commit's `git add` runs.
      env: gitOptionalLocksDisabledEnv(
        ceilingDir ? { ...process.env, GIT_CEILING_DIRECTORIES: ceilingDir } : process.env
      )
    })
    if (result.code !== 0) {
      return failedRepoStatus(
        root,
        result.stderr.trim() || `git status exited with code ${result.code}`
      )
    }
    if (result.stdoutTruncated) {
      throw new Error(
        'Git status was truncated. Reduce the change set and refresh before reviewing.'
      )
    }
    const parsed = parsePorcelainV2Status(result.stdout)
    return {
      rootPath: root.rootPath,
      relativePath: root.relativePath,
      displayName: root.displayName,
      ...(root.memberId ? { memberId: root.memberId } : {}),
      statusToken: await statusToken(root.rootPath, result.stdout, parsed.changes),
      ...parsed
    }
  } catch (error) {
    return failedRepoStatus(root, error)
  }
}

async function safeRealpath(targetPath: string): Promise<string> {
  // Resolving a path in a stopped WSL distro over 9P would start it (E9).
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

  for (const member of options.explicitMembers ?? []) {
    if (member.kind !== 'git') {
      continue
    }
    // The caller's verdict holds even if the distro starts mid-poll: a poll never asks twice (E9).
    const refusal = options.refusedMembers?.get(member.memberId)
    const real = refusal ? member.checkoutPath : await safeRealpath(member.checkoutPath)
    if (seenRealPaths.has(real)) {
      continue
    }
    seenRealPaths.add(real)
    candidates.push({
      rootPath: member.checkoutPath,
      relativePath: member.relativePath,
      displayName: member.displayName,
      isWorktreeOrSubmodule: true,
      memberId: member.memberId,
      ...(refusal ? { refusal } : {})
    })
  }

  if (options.discoverNested !== false) {
    const discovered = await discoverNestedGitRoots(options.workspaceRoot, options.discoveryOptions)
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

  const repositories: MultiRepoRepositoryStatus[] = []
  for (let i = 0; i < candidates.length; i += MAX_STATUS_CONCURRENCY) {
    const batch = candidates.slice(i, i + MAX_STATUS_CONCURRENCY)
    const batchResults = await Promise.all(
      batch.map(async (candidate) => {
        if (candidate.refusal) {
          return failedRepoStatus(candidate, candidate.refusal)
        }
        const ceilingDir = candidate.memberId
          ? path.dirname(await safeRealpath(candidate.rootPath))
          : discoveredCeilingDir
        return queryRepoStatus(candidate, ceilingDir)
      })
    )
    repositories.push(...batchResults)
  }

  const totalChangedFiles = repositories.reduce((sum, repo) => sum + repo.changes.length, 0)
  return {
    workspaceRoot: options.workspaceRoot,
    repositories,
    totalChangedFiles,
    scannedAt: Date.now()
  }
}
