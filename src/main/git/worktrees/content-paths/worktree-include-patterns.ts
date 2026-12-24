import { readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { listLinkedWorktreePaths } from '../../../../shared/git/worktrees/git-worktree-admin'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { supportsGitHookRun } from '../creation/git-hook-run-support'

const LIST_TIMEOUT_MS = 30_000
// Windows caps a whole command line at 32,767 characters.
const MAX_ARGUMENT_CHARS = 24_000
const PATH_CONCURRENCY = 32
const NODE_MODULES = 'node_modules'

type IgnoredEntry = { path: string; isDirectory: boolean }

function parentPaths(path: string): string[] {
  const parents: string[] = []
  for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
    parents.push(path.slice(0, slash))
  }
  return parents
}

async function listUntracked(
  repoPath: string,
  args: string[],
  options: GitRuntimeOptions
): Promise<IgnoredEntry[]> {
  const { stdout } = await gitExecFileAsync(['ls-files', '--others', '--ignored', '-z', ...args], {
    ...gitOptionsForWorktree(repoPath, options),
    timeout: LIST_TIMEOUT_MS
  })
  const listed = stdout.split('\0').filter(Boolean)
  const toPath = (entry: string): string => (entry.endsWith('/') ? entry.slice(0, -1) : entry)
  const parents = new Set(listed.flatMap((entry) => parentPaths(toPath(entry))))
  // Git also lists a parent when everything it visited inside matched; only the children are real matches.
  return listed
    .map((entry) => ({ path: toPath(entry), isDirectory: entry.endsWith('/') }))
    .filter(({ path }) => !parents.has(path))
}

/** Folder names a pattern spells out before its last segment, as literal text around any wildcards. */
function namedFolders(patterns: readonly string[]): { prefix: string; suffix: string }[] {
  return patterns
    .filter((pattern) => !pattern.startsWith('!'))
    .flatMap((pattern) => pattern.replace(/\/+$/, '').split('/').slice(0, -1))
    .map((segment) => ({
      prefix: (/^[^*?[\\]*/.exec(segment)?.[0] ?? '').toLowerCase(),
      suffix: segment.slice(segment.search(/[^*?\]\\]*$/)).toLowerCase()
    }))
    .filter(({ prefix, suffix }) => prefix || suffix)
}

/** Keeps git out of ignored folders no pattern names; searching every node_modules takes many seconds. */
function searchScope(
  ignored: readonly IgnoredEntry[],
  patterns: readonly string[],
  budget: number
): string[] {
  const named = namedFolders(patterns)
  const isNamed = (path: string): boolean => {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
    return named.some(({ prefix, suffix }) => name.startsWith(prefix) && name.endsWith(suffix))
  }
  const isNodeModules = (path: string): boolean => `/${path}`.endsWith(`/${NODE_MODULES}`)
  // One rule covers every node_modules, since a monorepo can hold more than a command line can list.
  const excludes = isNamed(NODE_MODULES) ? [] : [`:(exclude,glob)**/${NODE_MODULES}/**`]
  for (const { path, isDirectory } of ignored) {
    if (isDirectory && !isNodeModules(path) && !isNamed(path)) {
      excludes.push(`:(exclude,glob)${path.replace(/[*?[\\]/g, '\\$&')}/**`)
    }
  }
  const scope = ['--', '.']
  let remaining = budget
  for (const exclude of excludes) {
    remaining -= exclude.length + 3
    if (remaining < 0) {
      // Fewer excludes only makes the search slower, never wrong.
      break
    }
    scope.push(exclude)
  }
  return scope
}

/** Paths both listings cover: either side may name a whole folder where the other names its contents. */
function intersect(
  matches: readonly IgnoredEntry[],
  ignored: readonly IgnoredEntry[]
): IgnoredEntry[] {
  const matchedPaths = new Set(matches.map(({ path }) => path))
  const ignoredPaths = new Set(ignored.map(({ path }) => path))
  return [
    ...matches.filter(({ path }) => [path, ...parentPaths(path)].some((p) => ignoredPaths.has(p))),
    ...ignored.filter(({ path }) => parentPaths(path).some((p) => matchedPaths.has(p)))
  ]
}

/** The copier skips a folder that already exists, so one holding a literal entry is listed by its contents. */
async function expandAroundLiterals(
  repoPath: string,
  entry: IgnoredEntry,
  literals: ReadonlySet<string>
): Promise<IgnoredEntry[]> {
  if (literals.has(entry.path)) {
    return []
  }
  if (!entry.isDirectory || ![...literals].some((path) => path.startsWith(`${entry.path}/`))) {
    return [entry]
  }
  const children = await readdir(join(repoPath, entry.path), { withFileTypes: true }).catch(
    () => []
  )
  const expanded = await Promise.all(
    children.map((child) =>
      expandAroundLiterals(
        repoPath,
        { path: `${entry.path}/${child.name}`, isDirectory: child.isDirectory() },
        literals
      )
    )
  )
  return expanded.flat()
}

function isInside(folder: string, path: string): boolean {
  const fromFolder = relative(folder, path)
  return fromFolder !== '..' && !fromFolder.startsWith(`..${sep}`) && !isAbsolute(fromFolder)
}

/** Copying a linked worktree would leave two checkouts claiming one registration. */
async function withoutLinkedWorktrees(
  repoPath: string,
  entries: readonly IgnoredEntry[]
): Promise<IgnoredEntry[]> {
  const root = await realpath(repoPath)
  const worktrees = await Promise.all(
    (await listLinkedWorktreePaths(repoPath)).map((path) => realpath(path).catch(() => path))
  )
  const allowed = await mapWithConcurrency(entries, PATH_CONCURRENCY, async (entry) => {
    const path = join(root, entry.path)
    // Copies follow a top-level link, so its target counts; the repo itself is a checkout too.
    const target = await realpath(path).catch(() => path)
    const holdsWorktree =
      [root, ...worktrees].some((worktree) => isInside(target, worktree)) ||
      worktrees.some((worktree) => isInside(worktree, path))
    if (holdsWorktree) {
      console.warn(`[worktree-include] Skipping "${entry.path}": it contains another worktree`)
    }
    return !holdsWorktree
  })
  return entries.filter((_, index) => allowed[index])
}

/** Gitignored paths matching .gitignore-style patterns, minus the literal entries; git does the matching so the rules are exactly its own. */
export async function findWorktreeIncludePatternPaths(
  repoPath: string,
  patterns: readonly string[],
  literalPaths: readonly string[] = [],
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  const excludeArgs = patterns.map((pattern) => `--exclude=${pattern}`)
  const budget = MAX_ARGUMENT_CHARS - excludeArgs.reduce((sum, arg) => sum + arg.length + 3, 0)
  if (budget < 0) {
    console.warn('[worktree-include] Skipping patterns: they are too long to pass to git')
    return []
  }
  const ignored = await listUntracked(repoPath, ['--directory', '--exclude-standard'], options)
  if (ignored.length === 0) {
    return []
  }
  const matchArgs = [...excludeArgs, ...searchScope(ignored, patterns, budget)]
  const matches = await listUntracked(repoPath, ['--directory', ...matchArgs], options)
  // Before about Git 2.30, --directory misses matches inside ignored folders; this check's 2.36 floor covers that.
  if (!(await supportsGitHookRun(repoPath, options))) {
    const folders = new Set(matches.filter((entry) => entry.isDirectory).map(({ path }) => path))
    const files = await listUntracked(repoPath, matchArgs, options)
    const known = new Set(matches.map(({ path }) => path))
    matches.push(
      ...files.filter(
        ({ path }) => !known.has(path) && !parentPaths(path).some((parent) => folders.has(parent))
      )
    )
  }
  const literals = new Set(literalPaths)
  const entries = await mapWithConcurrency(intersect(matches, ignored), PATH_CONCURRENCY, (entry) =>
    expandAroundLiterals(repoPath, entry, literals)
  )
  return (await withoutLinkedWorktrees(repoPath, entries.flat())).map((entry) => entry.path)
}
