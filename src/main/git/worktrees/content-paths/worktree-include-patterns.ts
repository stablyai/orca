import { lstat, readdir, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { listLinkedWorktreePaths } from '#shared/git/worktrees/git-worktree-admin'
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

function excludeArguments(patterns: readonly string[]): string[] {
  return patterns.map((pattern) => `--exclude=${pattern}`)
}

function remainingArgumentChars(excludeArgs: readonly string[]): number {
  return MAX_ARGUMENT_CHARS - excludeArgs.reduce((sum, arg) => sum + arg.length + 3, 0)
}

export function patternArgumentsFit(patterns: readonly string[]): boolean {
  return remainingArgumentChars(excludeArguments(patterns)) >= 0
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

type NamedFolder = { prefix: string; suffix: string; maxDepth: number }

function parentSegments(pattern: string): string[] {
  return pattern
    .replace(/^\/|\/+$/g, '')
    .split('/')
    .slice(0, -1)
}

/** Literal text around any wildcards in a segment. */
function literalEnds(segment: string): { prefix: string; suffix: string } {
  const name = segment.toLowerCase()
  let prefix: string | undefined
  let suffix = ''
  // Git accepts both \[ and [[] for a literal opening bracket.
  for (const [token, escaped, single] of name.matchAll(/\\(.?)|\[([*?[\]])\]|./gsu)) {
    if (token === '[') {
      // Leave character classes to Git. Only trust literal text after the last possible delimiter.
      return { prefix: prefix ?? suffix, suffix: name.slice(name.search(/[^*?\]\\]*$/)) }
    }
    if (token === '*' || token === '?') {
      prefix ??= suffix
      suffix = ''
    } else {
      suffix += escaped ?? single ?? token
    }
  }
  return { prefix: prefix ?? suffix, suffix }
}

/** Folder names a pattern spells out before its last segment, as literal text around any wildcards. */
function namedFolders(patterns: readonly string[]): NamedFolder[] {
  return patterns
    .flatMap((pattern) => {
      const folders = parentSegments(pattern)
      // Below a named parent, a pattern without `**` matches nothing in folders deeper than the ones it lists.
      const maxDepth = pattern.includes('**') ? Infinity : folders.length
      return folders.map((segment) => ({ ...literalEnds(segment), maxDepth }))
    })
    .filter(({ prefix, suffix }) => prefix || suffix)
}

/** Levels a pattern such as `?/keep.txt` reaches before a segment that names a folder. */
function leadingWildcardDepth(pattern: string): number {
  const folders = parentSegments(pattern)
  const end = folders.findIndex((segment) => {
    const { prefix, suffix } = literalEnds(segment)
    return prefix || suffix
  })
  return end === -1 ? folders.length : end
}

/** Git for Windows turns a pathspec backslash into a slash, so wildcards are escaped as one-character classes. */
function escapeGlobPath(path: string): string {
  return path.replace(/\\/g, '\\\\').replace(/[*?[]/g, '[$&]')
}

/** Keeps git out of ignored folders no pattern names; searching every node_modules takes many seconds. */
export function searchScope(
  ignored: readonly IgnoredEntry[],
  patterns: readonly string[],
  budget: number
): string[] {
  const included = patterns.filter((pattern) => !pattern.startsWith('!'))
  const named = namedFolders(included)
  // A `**` pattern has no depth limit, so it would open every ignored folder to all the other patterns.
  const wildcardReaches = included
    .filter((pattern) => !pattern.includes('**'))
    .map((pattern) => ({
      parentDepth: leadingWildcardDepth(pattern),
      matchDepth: parentSegments(pattern).length + 1
    }))
  const isNamed = (path: string): boolean => {
    const names = path.toLowerCase().split('/')
    return named.some(({ prefix, suffix, maxDepth }) =>
      names.some(
        (name, index) =>
          (index === names.length - 1 || names.length <= maxDepth) &&
          name.startsWith(prefix) &&
          name.endsWith(suffix)
      )
    )
  }
  const isNodeModules = (path: string): boolean => `/${path}`.endsWith(`/${NODE_MODULES}`)
  // One rule covers every node_modules, since a monorepo can hold more than a command line can list.
  const excludes = isNamed(NODE_MODULES) ? [] : [`:(exclude,glob)**/${NODE_MODULES}/**`]
  for (const { path, isDirectory } of ignored) {
    if (!isDirectory || isNodeModules(path) || isNamed(path)) {
      continue
    }
    const depth = path.split('/').length
    const matchDepth = Math.max(
      depth,
      ...wildcardReaches.flatMap((reach) => (depth <= reach.parentDepth ? [reach.matchDepth] : []))
    )
    // Git still searches the levels a wildcard parent can match, but nothing below them.
    excludes.push(`:(exclude,glob)${escapeGlobPath(path)}/${'*/'.repeat(matchDepth - depth)}**`)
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
  literals: ReadonlySet<string>,
  literalParents: ReadonlySet<string>
): Promise<IgnoredEntry[]> {
  if (literals.has(entry.path)) {
    return []
  }
  if (!entry.isDirectory || !literalParents.has(entry.path)) {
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
        literals,
        literalParents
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

async function readLinkedCheckouts(
  repoPath: string
): Promise<{ root: string; linked: Set<string>; containers: Set<string> }> {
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
  return { root, linked, containers }
}

/** Lists a literal folder by its contents when it holds linked worktrees, leaving those checkouts out. */
export async function expandAroundLinkedWorktrees(
  repoPath: string,
  literalPaths: readonly string[]
): Promise<string[]> {
  const { root, linked, containers } = await readLinkedCheckouts(repoPath)
  const skipped: string[] = []
  const expand = async (entry: string): Promise<string[]> => {
    const path = join(root, entry)
    const target = await realpath(path).catch(() => path)
    if (!containers.has(pathKey(target))) {
      return [entry]
    }
    // The copier follows a top-level link, so a link to a checkout or its parent is left out too.
    if (linked.has(pathKey(target)) || (await lstat(path)).isSymbolicLink()) {
      skipped.push(entry)
      return []
    }
    const names = await readdir(path)
    const children = await mapWithConcurrency(names, PATH_CONCURRENCY, (name) =>
      expand(`${entry}/${name}`)
    )
    return children.flat()
  }
  const expanded = await mapWithConcurrency(literalPaths, PATH_CONCURRENCY, expand)
  if (skipped.length > 0) {
    console.warn(`[worktree-include] Skipping other worktrees: ${skipped.join(', ')}`)
  }
  return expanded.flat().sort()
}

/** Copying a linked worktree would leave two checkouts claiming one registration. */
export async function withoutLinkedWorktrees(
  repoPath: string,
  sortedPaths: readonly string[],
  limit: number
): Promise<string[]> {
  const { root, linked, containers } = await readLinkedCheckouts(repoPath)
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
  options: GitRuntimeOptions = {},
  scopePatterns: readonly string[] = patterns
): Promise<string[]> {
  const excludeArgs = excludeArguments(patterns)
  const budget = remainingArgumentChars(excludeArgs)
  if (budget < 0) {
    console.warn('[worktree-include] Skipping patterns: they are too long to pass to git')
    return []
  }
  const ignored = await listUntracked(repoPath, ['--directory', '--exclude-standard'], options)
  if (ignored.length === 0) {
    return []
  }
  const matchArgs = [...excludeArgs, ...searchScope(ignored, scopePatterns, budget)]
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
  const literalParents = new Set(literalPaths.flatMap(parentPaths))
  const entries = await mapWithConcurrency(intersect(matches, ignored), PATH_CONCURRENCY, (entry) =>
    expandAroundLiterals(repoPath, entry, literals, literalParents)
  )
  return entries.flat().map((entry) => entry.path)
}
