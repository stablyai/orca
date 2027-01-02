import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { DiscoveredGitRepoRoot } from '#shared/project/source-control/multi-repo-source-control-types'
import { isCanonicalPathContained } from '../task-folder/task-folder-symlink'

export type NestedGitDiscoveryOptions = {
  /** Maximum directory depth below workspaceRoot to scan (default: 2). */
  maxDepth?: number
  /** Maximum repositories returned (default: 32). */
  maxRepos?: number
  /** Forward-slash relative paths to skip (e.g. `vendor/big`). */
  ignoreRelativePaths?: readonly string[]
  /** Canonical authorized roots that `.git` `gitdir:` pointer files may target (e.g. linked worktrees). */
  authorizedRoots?: readonly string[]
}

const DEFAULT_SKIP_DIRS = new Set([
  '.git',
  '.orca',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  'venv',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__'
])

function normalizeRel(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

function discoveryLimits({ maxDepth = 2, maxRepos = 32 }: NestedGitDiscoveryOptions) {
  return {
    maxDepth: Math.max(0, Math.min(maxDepth, 6)),
    maxRepos: Math.max(1, Math.min(maxRepos, 128))
  }
}

async function probeGitMarker(
  dirPath: string,
  canonicalRoot: string,
  authorizedRoots?: readonly string[]
): Promise<'dir' | 'file' | null> {
  try {
    const gitEntryPath = path.join(dirPath, '.git')
    const stat = await fs.lstat(gitEntryPath)
    if (stat.isSymbolicLink()) {
      return null
    }
    if (stat.isDirectory()) {
      const headStat = await fs.lstat(path.join(gitEntryPath, 'HEAD')).catch(() => null)
      if (!headStat || headStat.isSymbolicLink() || !headStat.isFile()) {
        return null
      }
      return 'dir'
    }
    if (stat.isFile()) {
      const raw = await fs.readFile(gitEntryPath, 'utf8')
      const match = /^gitdir:\s*(.+)$/m.exec(raw)
      const targetRaw = match?.[1]?.trim()
      if (!targetRaw) {
        return null
      }
      const resolvedTarget = path.resolve(dirPath, targetRaw)
      const canonicalTarget = await fs.realpath(resolvedTarget).catch(() => null)
      if (!canonicalTarget) {
        return null
      }
      const insideWorkspace = isCanonicalPathContained(canonicalTarget, canonicalRoot)
      const insideAuthorized = authorizedRoots
        ? authorizedRoots.some((root) => isCanonicalPathContained(canonicalTarget, root))
        : canonicalTarget.includes(`${path.sep}.git${path.sep}worktrees${path.sep}`)
      if (!insideWorkspace && !insideAuthorized) {
        return null
      }
      return 'file'
    }
    return null
  } catch {
    return null
  }
}

type QueuedFolder = { dirPath: string; relPath: string; depth: number }

function enqueueChildFolders(
  queue: QueuedFolder[],
  parent: QueuedFolder,
  entries: Dirent[],
  ignoreSet: ReadonlySet<string>
): void {
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || DEFAULT_SKIP_DIRS.has(entry.name)) {
      continue
    }
    const relPath = parent.relPath === '.' ? entry.name : `${parent.relPath}/${entry.name}`
    if (ignoreSet.has(relPath)) {
      continue
    }
    queue.push({
      dirPath: path.join(parent.dirPath, entry.name),
      relPath,
      depth: parent.depth + 1
    })
  }
}

/** Discover Git repositories (both `.git` dirs and `.git` worktree/submodule files) inside a workspace folder
 * using bounded async BFS so large monorepo/nested-repo trees stay fast and predictable. */
export async function discoverNestedGitRoots(
  workspaceRoot: string,
  options: NestedGitDiscoveryOptions = {}
): Promise<DiscoveredGitRepoRoot[]> {
  // Resolve the root itself (a folder workspace may be registered via a symlink path) while still
  // refusing symlinked subdirectories during traversal so discovery never escapes `canonicalRoot`.
  const canonicalRoot = await fs.realpath(workspaceRoot).catch(() => null)
  if (!canonicalRoot) {
    return []
  }
  const rootStat = await fs.stat(canonicalRoot).catch(() => null)
  if (!rootStat || !rootStat.isDirectory()) {
    return []
  }

  const { maxDepth, maxRepos } = discoveryLimits(options)
  const ignoreSet = new Set(
    (options.ignoreRelativePaths ?? []).map(normalizeRel).filter((entry) => entry.length > 0)
  )

  const results: DiscoveredGitRepoRoot[] = []
  const queue: QueuedFolder[] = [{ dirPath: workspaceRoot, relPath: '.', depth: 0 }]

  while (queue.length > 0 && results.length < maxRepos) {
    const current = queue.shift()!
    if (current.relPath !== '.' && ignoreSet.has(current.relPath)) {
      continue
    }
    const currentReal = await fs.realpath(current.dirPath).catch(() => null)
    if (!currentReal || !isCanonicalPathContained(currentReal, canonicalRoot)) {
      continue
    }

    const marker = await probeGitMarker(current.dirPath, canonicalRoot, options.authorizedRoots)
    if (marker) {
      results.push({
        rootPath: current.dirPath,
        relativePath: current.relPath,
        displayName: path.basename(current.dirPath),
        isWorktreeOrSubmodule: marker === 'file'
      })
      if (results.length >= maxRepos) {
        break
      }
    }

    if (current.depth >= maxDepth) {
      continue
    }

    let entries: Dirent[]
    try {
      entries = await fs.readdir(current.dirPath, { withFileTypes: true })
    } catch {
      continue
    }

    enqueueChildFolders(queue, current, entries, ignoreSet)
  }

  return results
}

/** The named folders that discovery would list as repositories, found without scanning the workspace folder. */
export async function resolveNestedGitRoots(
  workspaceRoot: string,
  rootPaths: readonly string[],
  options: Omit<NestedGitDiscoveryOptions, 'ignoreRelativePaths'> = {},
  /** Repositories already listed besides the named ones. */
  unnamedCount = 0
): Promise<DiscoveredGitRepoRoot[]> {
  const canonicalRoot = await fs.realpath(workspaceRoot).catch(() => null)
  if (!canonicalRoot) {
    return []
  }
  const { maxDepth, maxRepos } = discoveryLimits(options)
  const candidates = rootPaths.filter((rootPath) => {
    const segments = path.relative(workspaceRoot, rootPath).split(path.sep).filter(Boolean)
    return segments.length <= maxDepth && !segments.some((name) => DEFAULT_SKIP_DIRS.has(name))
  })
  const roots = await Promise.all(
    candidates.map(async (rootPath): Promise<DiscoveredGitRepoRoot | null> => {
      const real = await fs.realpath(rootPath).catch(() => null)
      // Discovery follows no link below the workspace folder.
      const unlinked = path.join(canonicalRoot, path.relative(workspaceRoot, rootPath))
      if (real !== unlinked || !isCanonicalPathContained(real, canonicalRoot)) {
        return null
      }
      const marker = await probeGitMarker(rootPath, canonicalRoot, options.authorizedRoots)
      return marker
        ? {
            rootPath,
            relativePath: normalizeRel(path.relative(workspaceRoot, rootPath)) || '.',
            displayName: path.basename(rootPath),
            isWorktreeOrSubmodule: marker === 'file'
          }
        : null
    })
  )
  return roots.filter((root) => root !== null).slice(0, Math.max(0, maxRepos - unnamedCount))
}
