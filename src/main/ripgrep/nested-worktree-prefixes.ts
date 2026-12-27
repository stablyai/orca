import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  isFileExtensionGlob,
  splitSearchGlobPatterns
} from '../../shared/file-search/text-search-glob-patterns'
import { buildExcludePathPrefixes } from '../../shared/quick-open/quick-open-filter'
import { resolveGitCommonDir, resolveGitDir } from '../git/source-control/resolve-git-dir'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'

const READ_CONCURRENCY = 16
const READ_TIMEOUT_MS = 2_000
// `git worktree move` rewrites a pointer without touching the folder that holds the entries.
const POINTERS_MAX_AGE_MS = 30_000

type WorktreePointers = {
  mtimeMs: number
  createdAt: number
  dotGitByEntry: Map<string, Promise<string>>
}
const pointersByAdminDir = new BoundedMap<string, WorktreePointers>({ maxEntries: 16 })

/** Nested worktrees a text search leaves out, unless the include could be naming one. */
export async function nestedWorktreesToSkip({
  rootPath,
  options: { includePattern = '' },
  wslDistroForOutput,
  signal
}: {
  rootPath: string
  options: { includePattern?: string }
  wslDistroForOutput?: string
  signal?: AbortSignal
}): Promise<string[]> {
  const includes = splitSearchGlobPatterns(includePattern).filter((glob) => !glob.startsWith('!'))
  const names = includes.filter((glob) => !isFileExtensionGlob(glob))
  // rg inside WSL sees other paths than Node does.
  if (wslDistroForOutput || names.some((name) => /[\\/*?[\]{}]/.test(name))) {
    return []
  }
  const finished = new AbortController()
  const readSignal = signal ? AbortSignal.any([signal, finished.signal]) : finished.signal
  const prefixes = await withTimeout(
    nestedWorktreePrefixes(rootPath, readSignal),
    READ_TIMEOUT_MS,
    []
  ).finally(() => finished.abort())
  // Include globs match composed and decomposed names alike.
  const named = new Set(names.map((name) => name.normalize('NFC')))
  return prefixes.some((prefix) =>
    prefix
      .normalize('NFC')
      .split('/')
      .some((part) => named.has(part))
  )
    ? []
    : prefixes
}

/** Root-relative folders of linked worktrees checked out inside `rootPath`, each a copy of the same repository. */
async function nestedWorktreePrefixes(rootPath: string, signal: AbortSignal): Promise<string[]> {
  const root = windowsFsPath(rootPath)
  const gitDir = await resolveGitDir(root)
  // A folder that only holds a bare repository has no files of its own, so its worktrees are the content.
  if (!(await stat(join(gitDir, 'index')).catch(() => null))) {
    return []
  }
  const adminDir = join(await resolveGitCommonDir(gitDir), 'worktrees')
  const admin = await stat(adminDir).catch(() => null)
  if (!admin) {
    return []
  }
  const dotGitByEntry = reusableDotGitPaths(adminDir, admin.mtimeMs)
  const [entries, realAdminDir] = await Promise.all([
    readdir(adminDir).catch(() => []),
    realpath(adminDir).catch(() => adminDir)
  ])
  // Git records real paths, while the root may be reached through a link.
  const roots = [...new Set([root, await realpath(root)])]
  const prefixes = await mapWithConcurrency(entries, READ_CONCURRENCY, async (name) => {
    throwIfSignalAborted(signal)
    const entry = join(adminDir, name)
    const readPrefix = async (reading: Promise<string>): Promise<string | undefined> => {
      dotGitByEntry.set(name, reading)
      const dotGit = await reading
      // Git creates an entry before its pointer.
      if (!dotGit) {
        dotGitByEntry.delete(name)
        return undefined
      }
      // Git 2.48+ may write it relative to the entry.
      const paths = [resolve(entry, dotGit, '..')]
      return roots.flatMap((from) => buildExcludePathPrefixes(from, paths))[0]
    }
    const known = dotGitByEntry.get(name)
    let prefix = await readPrefix(known ?? readDotGitPath(entry))
    // A stale pointer may only keep a folder in the search, never leave it out.
    if (known && prefix) {
      prefix = await readPrefix(readDotGitPath(entry))
    }
    return prefix && (await isCheckoutOf(join(root, prefix), entry, join(realAdminDir, name)))
      ? prefix
      : null
  })
  return prefixes.filter((prefix) => prefix !== null)
}

function reusableDotGitPaths(adminDir: string, mtimeMs: number): Map<string, Promise<string>> {
  const now = performance.now()
  const known = pointersByAdminDir.get(adminDir)
  if (known?.mtimeMs === mtimeMs && now - known.createdAt < POINTERS_MAX_AGE_MS) {
    return known.dotGitByEntry
  }
  const dotGitByEntry = new Map<string, Promise<string>>()
  pointersByAdminDir.set(adminDir, { mtimeMs, createdAt: now, dotGitByEntry })
  return dotGitByEntry
}

async function readDotGitPath(entry: string): Promise<string> {
  return (await readFile(join(entry, 'gitdir'), 'utf8').catch(() => '')).trim()
}

/** Git keeps the entry of a deleted worktree, whose folder may since hold a submodule or another repository. */
async function isCheckoutOf(folder: string, entry: string, realEntry: string): Promise<boolean> {
  const pointed = resolve(await resolveGitDir(folder))
  if (pointed === entry || pointed === realEntry) {
    return true
  }
  const [gitDir, expected] = await Promise.all(
    [pointed, entry].map((path) => realpath(path).catch(() => null))
  )
  return gitDir !== null && gitDir === expected
}
