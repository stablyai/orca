import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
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

/** Nested worktrees a text search leaves out, unless the include could be naming one. */
export async function nestedWorktreesToSkip({
  rootPath,
  options: { includePattern = '' },
  wslDistroForOutput
}: {
  rootPath: string
  options: { includePattern?: string }
  wslDistroForOutput?: string
}): Promise<string[]> {
  const includes = splitSearchGlobPatterns(includePattern).filter((glob) => !glob.startsWith('!'))
  const names = includes.filter((glob) => !isFileExtensionGlob(glob))
  // rg inside WSL sees other paths than Node does.
  if (wslDistroForOutput || names.some((name) => /[\\/*?[\]{}]/.test(name))) {
    return []
  }
  const prefixes = await withTimeout(
    nestedWorktreePrefixes(rootPath).catch(() => []),
    READ_TIMEOUT_MS,
    []
  )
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
async function nestedWorktreePrefixes(rootPath: string): Promise<string[]> {
  const root = windowsFsPath(rootPath)
  const gitDir = await resolveGitDir(root)
  // A folder that only holds a bare repository has no files of its own, so its worktrees are the content.
  if (!(await stat(join(gitDir, 'index')).catch(() => null))) {
    return []
  }
  const adminDir = join(await resolveGitCommonDir(gitDir), 'worktrees')
  const entries = await readdir(adminDir).catch(() => [])
  // Git records real paths, while the root may be reached through a link.
  const roots = [...new Set([root, await realpath(root)])]
  const prefixes = await mapWithConcurrency(entries, READ_CONCURRENCY, async (name) => {
    const entry = join(adminDir, name)
    const dotGit = (await readFile(join(entry, 'gitdir'), 'utf8').catch(() => '')).trim()
    // Git 2.48+ may write it relative to the entry.
    const paths = dotGit ? [resolve(entry, dotGit, '..')] : []
    const prefix = roots.flatMap((from) => buildExcludePathPrefixes(from, paths))[0]
    return prefix && (await isCheckoutOf(join(root, prefix), entry)) ? prefix : null
  })
  return prefixes.filter((prefix) => prefix !== null)
}

/** Git keeps the entry of a deleted worktree, whose folder may since hold a submodule or another repository. */
async function isCheckoutOf(folder: string, entry: string): Promise<boolean> {
  const [gitDir, expected] = await Promise.all([
    resolveGitDir(folder).then((path) => realpath(path).catch(() => null)),
    realpath(entry).catch(() => null)
  ])
  return gitDir !== null && gitDir === expected
}
