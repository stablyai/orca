import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  canDescendInto,
  isPathIncluded,
  isSafeIncludePath,
  mayNegateInside,
  stepInclusion,
  type IncludeRule
} from './worktree-include-patterns'

const WORKTREE_INCLUDE_LIST_TIMEOUT_MS = 30_000
const WORKTREE_INCLUDE_MAX_WALK_ENTRIES = 20_000
const WORKTREE_INCLUDE_MAX_WALK_DEPTH = 32
const WORKTREE_INCLUDE_SEED_CONCURRENCY = 8

type Seed = { segments: string[]; isDirectory: boolean }
type WalkScope = { paths: string[]; incomplete: boolean }
type WalkContext = { repoPath: string; rules: IncludeRule[]; visited: number }

/** Ignored files plus ignored directories collapsed to one "dir/" entry; pathspec globs would descend into all of them. */
async function listIgnoredEntries(repoPath: string, options: GitRuntimeOptions): Promise<Seed[]> {
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { ...gitOptionsForWorktree(repoPath, options), timeout: WORKTREE_INCLUDE_LIST_TIMEOUT_MS }
  )
  return stdout
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const isDirectory = entry.endsWith('/')
      return { segments: (isDirectory ? entry.slice(0, -1) : entry).split('/'), isDirectory }
    })
}

async function existingLiteralSeeds(repoPath: string, literals: string[]): Promise<Seed[]> {
  const seeds = await mapWithConcurrency(
    literals,
    WORKTREE_INCLUDE_SEED_CONCURRENCY,
    async (relativePath): Promise<Seed | null> => {
      try {
        const stats = await lstat(join(repoPath, relativePath))
        return { segments: relativePath.split('/'), isDirectory: stats.isDirectory() }
      } catch {
        return null
      }
    }
  )
  return seeds.filter((seed): seed is Seed => seed !== null)
}

async function walkDirectory(
  context: WalkContext,
  segments: string[],
  included: boolean,
  depth: number,
  scope: WalkScope
): Promise<void> {
  const { rules } = context
  if (included && !mayNegateInside(rules, segments)) {
    scope.paths.push(segments.join('/'))
    return
  }
  if (!included && !canDescendInto(rules, segments)) {
    return
  }
  if (depth >= WORKTREE_INCLUDE_MAX_WALK_DEPTH) {
    scope.incomplete = true
    return
  }
  let children
  try {
    const directoryPath = join(context.repoPath, ...segments)
    // Recheck right before listing so a directory swapped for a symlink is not followed.
    if (!(await lstat(directoryPath)).isDirectory()) {
      scope.incomplete = true
      return
    }
    children = await readdir(directoryPath, { withFileTypes: true })
  } catch {
    scope.incomplete = true
    return
  }
  for (const child of children) {
    if (child.name === '.git') {
      continue
    }
    if (++context.visited > WORKTREE_INCLUDE_MAX_WALK_ENTRIES) {
      scope.incomplete = true
      return
    }
    const childSegments = [...segments, child.name]
    // Dirent reports a symlink as a non-directory, so linked directories are never followed.
    const isDirectory = child.isDirectory()
    const childIncluded = stepInclusion(rules, childSegments, isDirectory, included)
    if (isDirectory) {
      await walkDirectory(context, childSegments, childIncluded, depth + 1, scope)
    } else if (childIncluded) {
      if (
        child.isSymbolicLink() &&
        (await isBlockedLinkedDirectory(
          context,
          childSegments,
          stepInclusion(rules, childSegments, true, included)
        ))
      ) {
        continue
      }
      scope.paths.push(childSegments.join('/'))
    }
  }
}

/** The copier follows a linked directory whole, so it must pass as a directory and hold no exclusions. */
async function isBlockedLinkedDirectory(
  context: WalkContext,
  segments: string[],
  includedAsDirectory: boolean
): Promise<boolean> {
  try {
    const stats = await lstat(join(context.repoPath, ...segments))
    if (
      !stats.isSymbolicLink() ||
      !(await stat(join(context.repoPath, ...segments))).isDirectory()
    ) {
      return false
    }
  } catch {
    return false
  }
  if (!includedAsDirectory) {
    return true
  }
  if (!mayNegateInside(context.rules, segments)) {
    return false
  }
  console.warn(
    `[worktree-include] Skipping symlink "${segments.join('/')}": exclusions inside a linked path cannot be applied`
  )
  return true
}

async function collectSeed(context: WalkContext, seed: Seed): Promise<string[]> {
  const included = isPathIncluded(context.rules, seed.segments, seed.isDirectory)
  if (!seed.isDirectory) {
    return included &&
      !(await isBlockedLinkedDirectory(
        context,
        seed.segments,
        isPathIncluded(context.rules, seed.segments, true)
      ))
      ? [seed.segments.join('/')]
      : []
  }
  const scope: WalkScope = { paths: [], incomplete: false }
  await walkDirectory(context, seed.segments, included, 0, scope)
  if (scope.incomplete) {
    // A half-walked directory would copy a surprising subset, so none of it is kept.
    console.warn(
      `[worktree-include] Skipping "${seed.segments.join('/')}": walk limit reached (${WORKTREE_INCLUDE_MAX_WALK_ENTRIES} entries, depth ${WORKTREE_INCLUDE_MAX_WALK_DEPTH}) or unreadable directory`
    )
    return []
  }
  return scope.paths
}

/** A directory already returned covers everything inside it. */
export function dropPathsUnderReturnedDirectories(paths: Set<string>): string[] {
  return Array.from(paths).filter((path) => {
    const segments = path.split('/')
    for (let depth = 1; depth < segments.length; depth++) {
      if (paths.has(segments.slice(0, depth).join('/'))) {
        return false
      }
    }
    return true
  })
}

/** Candidates for a file that contains patterns; callers still filter them through check-ignore. */
export async function resolvePatternIncludeCandidates(
  repoPath: string,
  rules: IncludeRule[],
  literals: string[],
  hasPositivePattern: boolean,
  options: GitRuntimeOptions
): Promise<string[]> {
  const [listed, literalSeeds] = await Promise.all([
    hasPositivePattern ? listIgnoredEntries(repoPath, options) : Promise.resolve<Seed[]>([]),
    existingLiteralSeeds(repoPath, literals)
  ])
  const context: WalkContext = { repoPath, rules, visited: 0 }
  // One walk per path, so a duplicated seed cannot charge the shared walk budget twice.
  const seedsByPath = new Map<string, Seed>()
  for (const seed of [...listed, ...literalSeeds]) {
    const path = seed.segments.join('/')
    if (isSafeIncludePath(path) && !seedsByPath.has(path)) {
      seedsByPath.set(path, seed)
    }
  }
  const seeds = Array.from(seedsByPath.values())
  const perSeed = await mapWithConcurrency(seeds, WORKTREE_INCLUDE_SEED_CONCURRENCY, (seed) =>
    collectSeed(context, seed)
  )
  return Array.from(new Set(perSeed.flat()))
}
