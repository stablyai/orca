import fs from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import type {
  DiscoveredGitRepoRoot,
  MultiRepoFileChange,
  MultiRepoRepositoryStatus,
  MultiRepoWorkspaceStatusSnapshot
} from '../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { discoverNestedGitRoots, type NestedGitDiscoveryOptions } from './nested-git-root-discovery'

export type CollectMultiRepoStatusOptions = {
  workspaceRoot: string
  explicitMembers?: readonly TaskFolderMemberCheckout[]
  discoveryOptions?: NestedGitDiscoveryOptions
  /** Set false when explicitMembers alone should be inspected without filesystem scanning. */
  discoverNested?: boolean
}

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
      if (token.startsWith('2 ')) {
        i += 1
      }
      if (filePath) {
        changes.push({
          path: filePath,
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

async function queryRepoStatus(
  root: DiscoveredGitRepoRoot,
  ceilingDir?: string
): Promise<MultiRepoRepositoryStatus> {
  try {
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
      ...(ceilingDir ? { env: { ...process.env, GIT_CEILING_DIRECTORIES: ceilingDir } } : {})
    })
    if (result.code !== 0) {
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
        error: result.stderr.trim() || `git status exited with code ${result.code}`
      }
    }
    const parsed = parsePorcelainV2Status(result.stdout)
    return {
      rootPath: root.rootPath,
      relativePath: root.relativePath,
      displayName: root.displayName,
      ...(root.memberId ? { memberId: root.memberId } : {}),
      ...parsed
    }
  } catch (error) {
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
}

async function safeRealpath(targetPath: string): Promise<string> {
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
  const candidates: DiscoveredGitRepoRoot[] = []
  const seenRealPaths = new Set<string>()

  for (const member of options.explicitMembers ?? []) {
    if (member.kind !== 'git') {
      continue
    }
    const real = await safeRealpath(member.checkoutPath)
    if (seenRealPaths.has(real)) {
      continue
    }
    seenRealPaths.add(real)
    candidates.push({
      rootPath: member.checkoutPath,
      relativePath: member.relativePath,
      displayName: member.displayName,
      isWorktreeOrSubmodule: true,
      memberId: member.memberId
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
