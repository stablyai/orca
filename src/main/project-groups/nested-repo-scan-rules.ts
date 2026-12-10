import type { NestedRepoScanOptions } from '../../shared/project/groups/project-group-types'
import {
  compileGlobSegment,
  compilePathSegments,
  globSegmentMatches,
  pathSegmentsMatch,
  toWildmatchBytes,
  type GlobSegment
} from './gitignore-glob'

export type NestedRepoDirectoryEntry = {
  name: string
  isDirectory: boolean
  isSymlink?: boolean
}

export type NestedRepoScanFilesystem = {
  readDirectory: (dirPath: string) => Promise<NestedRepoDirectoryEntry[]>
  readTextFile?: (filePath: string) => Promise<string>
  joinPath: (parentPath: string, childName: string) => string
  basename: (path: string) => string
  hasGitMarker: (path: string) => Promise<boolean> | boolean
  isSelectedPathGitRepo: (path: string) => Promise<boolean> | boolean
}

type IgnoreRule = {
  pattern: string
  segmentPatterns: GlobSegment[]
  memoizePathWalk: boolean
  negate: boolean
  basenameOnly: boolean
  baseSegments: string[]
}

export type TraversalFolder = {
  path: string
  depth: number
  segments: string[]
  ignoreRules: IgnoreRule[]
}

export type NormalizedNestedRepoScanOptions = {
  maxDepth: number
  maxRepos: number
  timeoutMs: number | null
  includeGitRoot: boolean
  includeNestedRepos: boolean
  worktreeRepositoriesOnly: boolean
  ignoreGitignoreRules: boolean
}

const DEFAULT_MAX_DEPTH = 3
const DEFAULT_MAX_REPOS = 100

const SKIPPED_DIRS = new Set([
  'node_modules',
  '.next',
  'dist',
  'build',
  '.cache',
  'vendor',
  '__pycache__',
  '.turbo',
  '.parcel-cache'
])

// Generated output and package-manager caches. `.gitignore` normally hides these, so only the
// scan that ignores those rules must prune them itself.
const GENERATED_DIRS = new Set([
  'Binaries',
  'DerivedDataCache',
  'Intermediate',
  'Saved',
  'Library',
  'out',
  'target',
  'Temp',
  'Logs',
  '.venv',
  'venv',
  '.gradle',
  '.terraform',
  'Pods',
  'Carthage'
])

const VCS_METADATA_DIRS = new Set(['.git', '.svn', '.hg', '.jj', '.sl', '.repo', 'CVS'])

export function normalizeNestedRepoScanOptions(options: unknown): NormalizedNestedRepoScanOptions {
  const raw = options && typeof options === 'object' ? (options as NestedRepoScanOptions) : {}
  return {
    maxDepth:
      typeof raw.maxDepth === 'number' && Number.isFinite(raw.maxDepth)
        ? Math.max(1, Math.min(8, Math.floor(raw.maxDepth)))
        : DEFAULT_MAX_DEPTH,
    maxRepos:
      typeof raw.maxRepos === 'number' && Number.isFinite(raw.maxRepos)
        ? Math.max(1, Math.min(500, Math.floor(raw.maxRepos)))
        : DEFAULT_MAX_REPOS,
    timeoutMs:
      raw.timeoutMs === null
        ? null
        : typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs)
          ? Math.max(500, Math.min(30_000, Math.floor(raw.timeoutMs)))
          : null,
    includeGitRoot: raw.includeGitRoot === true,
    includeNestedRepos: raw.includeNestedRepos === true,
    worktreeRepositoriesOnly: raw.worktreeRepositoriesOnly === true,
    ignoreGitignoreRules: raw.ignoreGitignoreRules === true
  }
}

export function shouldSkipNestedRepoDirectory(
  name: string,
  depth: number,
  skipGenerated = false
): boolean {
  if (VCS_METADATA_DIRS.has(name)) {
    return true
  }
  if (SKIPPED_DIRS.has(name)) {
    return true
  }
  if (skipGenerated && GENERATED_DIRS.has(name)) {
    return true
  }
  return depth > 0 && name.startsWith('.')
}

function parseGitignoreRules(content: string, baseSegments: string[]): IgnoreRule[] {
  return content
    .split(/\r?\n/)
    .map((rawLine) => rawLine.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => {
      const negate = line.startsWith('!')
      const unprefixed = negate ? line.slice(1) : line
      const anchored = unprefixed.startsWith('/')
      const pattern = toWildmatchBytes(unprefixed.replace(/^\/+/, '').replace(/\/+$/, ''))
      const basenameOnly = !anchored && !pattern.includes('/')
      const segmentPatterns = basenameOnly
        ? [compileGlobSegment(pattern)]
        : compilePathSegments(pattern)
      return {
        pattern,
        segmentPatterns,
        // Multiple ** segments can revisit pattern/candidate pairs exponentially.
        memoizePathWalk: segmentPatterns.filter((segment) => segment === '**').length > 1,
        negate,
        basenameOnly,
        baseSegments
      }
    })
    .filter((rule) => rule.pattern.length > 0)
}

export function isIgnoredNestedRepoDirectory(
  name: string,
  segments: string[],
  rules: IgnoreRule[],
  skipGenerated = false
): boolean {
  let ignored = false
  const matchSegments = rules.length > 0 ? segments.map(toWildmatchBytes) : segments
  for (const rule of rules) {
    if (segments.length <= rule.baseSegments.length) {
      continue
    }
    // A rule without a slash tests only this folder's name: the scan never walks ignored folders.
    const matches = rule.basenameOnly
      ? globSegmentMatches(rule.segmentPatterns[0], matchSegments.at(-1) ?? '')
      : pathSegmentsMatch(
          rule.segmentPatterns,
          matchSegments.slice(rule.baseSegments.length),
          rule.memoizePathWalk
        )
    if (matches) {
      ignored = !rule.negate
    }
  }
  return ignored || shouldSkipNestedRepoDirectory(name, segments.length - 1, skipGenerated)
}

export async function readNestedRepoGitignoreRules(args: {
  folderPath: string
  entries: NestedRepoDirectoryEntry[]
  filesystem: NestedRepoScanFilesystem
  baseSegments: string[]
}): Promise<IgnoreRule[]> {
  if (!args.filesystem.readTextFile || !args.entries.some((entry) => entry.name === '.gitignore')) {
    return []
  }
  try {
    const content = await args.filesystem.readTextFile(
      args.filesystem.joinPath(args.folderPath, '.gitignore')
    )
    return parseGitignoreRules(content, args.baseSegments)
  } catch {
    return []
  }
}
