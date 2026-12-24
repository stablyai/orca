import { readdir, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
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

type PatternFolder = { prefix: string; suffix: string; anyDepth: boolean }

/** Folders each pattern names before its last segment, as literal text around any wildcards. */
function patternFolders(patterns: readonly string[]): PatternFolder[][] {
  return patterns
    .filter((pattern) => !pattern.startsWith('!'))
    .map((pattern) =>
      pattern
        .replace(/^\/|\/+$/g, '')
        .split('/')
        .slice(0, -1)
        .map((segment) => ({
          prefix: (/^[^*?[\\]*/.exec(segment)?.[0] ?? '').toLowerCase(),
          suffix: segment.slice(segment.search(/[^*?\]\\]*$/)).toLowerCase(),
          anyDepth: segment === '**'
        }))
    )
    .filter((folders) => folders.some(isNamed))
}

function isNamed({ prefix, suffix }: PatternFolder): boolean {
  return prefix !== '' || suffix !== ''
}

function matchesName({ prefix, suffix }: PatternFolder, name: string): boolean {
  return name.startsWith(prefix) && name.endsWith(suffix)
}

/** Whether a pattern can match below the path once a folder it names is part of that path. */
function canMatchInside(folders: readonly PatternFolder[], names: readonly string[]): boolean {
  let positions = new Set([0])
  for (const name of names) {
    const next = new Set<number>()
    for (let position of positions) {
      for (; folders[position]?.anyDepth; position++) {
        next.add(position)
      }
      if (position < folders.length && matchesName(folders[position], name)) {
        next.add(position + 1)
      }
    }
    if (next.size === 0) {
      return false
    }
    positions = next
  }
  return Math.max(...positions) > folders.findIndex(isNamed)
}

/** Git for Windows turns a pathspec backslash into a slash, so wildcards are escaped as one-character classes. */
function escapeGlobPath(path: string): string {
  return path.replace(/\\/g, '\\\\').replace(/[*?[]/g, '[$&]')
}

/** Keeps git out of ignored folders no pattern names; searching every node_modules takes many seconds. */
function searchScope(
  ignored: readonly IgnoredEntry[],
  patterns: readonly string[],
  budget: number
): string[] {
  const folders = patternFolders(patterns)
  const isNodeModules = (path: string): boolean => `/${path}`.endsWith(`/${NODE_MODULES}`)
  // One rule covers every node_modules, since a monorepo can hold more than a command line can list.
  const namesNodeModules = folders
    .flat()
    .some((folder) => isNamed(folder) && matchesName(folder, NODE_MODULES))
  const excludes = namesNodeModules ? [] : [`:(exclude,glob)**/${NODE_MODULES}/**`]
  const isReachable = (path: string): boolean => {
    const names = path.toLowerCase().split('/')
    return folders.some((pattern) => canMatchInside(pattern, names))
  }
  let remaining = budget - excludes.join('').length - 3
  for (const { path, isDirectory } of ignored) {
    if (!isDirectory || isNodeModules(path) || isReachable(path)) {
      continue
    }
    const exclude = `:(exclude,glob)${escapeGlobPath(path)}/**`
    remaining -= exclude.length + 3
    if (remaining < 0) {
      // Fewer excludes only makes the search slower, never wrong.
      break
    }
    excludes.push(exclude)
  }
  return ['--', '.', ...excludes]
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

function pathKey(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function* ancestors(path: string): Generator<string> {
  let current = pathKey(path)
  while (true) {
    yield current
    const parent = dirname(current)
    if (parent === current) {
      return
    }
    current = parent
  }
}

/** Copying a linked worktree would leave two checkouts claiming one registration. */
export async function withoutLinkedWorktrees(
  repoPath: string,
  sortedPaths: readonly string[],
  limit: number
): Promise<string[]> {
  const root = await realpath(repoPath)
  const worktrees = await Promise.all(
    (await listLinkedWorktreePaths(repoPath)).map((path) => realpath(path).catch(() => path))
  )
  const linked = new Set(worktrees.map(pathKey))
  const containers = new Set<string>()
  for (const checkout of [root, ...worktrees]) {
    for (const ancestor of ancestors(checkout)) {
      containers.add(ancestor)
    }
  }

  const allowed: string[] = []
  for (let start = 0; start < sortedPaths.length; start += PATH_CONCURRENCY) {
    const batch = sortedPaths.slice(start, start + PATH_CONCURRENCY)
    const safe = await Promise.all(
      batch.map(async (entry) => {
        const path = join(root, entry)
        // The copier follows top-level links, but the entry itself can also be inside a checkout.
        const target = await realpath(path).catch(() => path)
        if (
          containers.has(pathKey(target)) ||
          [...ancestors(path)].some((parent) => linked.has(parent))
        ) {
          console.warn(`[worktree-include] Skipping "${entry}": it contains another worktree`)
          return false
        }
        return true
      })
    )
    allowed.push(...batch.filter((_, index) => safe[index]))
    if (allowed.length >= limit) {
      return allowed.slice(0, limit)
    }
  }
  return allowed
}

/** Gitignored paths matching .gitignore-style patterns, minus the literal entries; git does the matching so the rules are exactly its own. */
export async function listWorktreeIncludePatternCandidates(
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
  return entries.flat().map((entry) => entry.path)
}
