import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { resolveGitDir } from '../git/source-control/resolve-git-dir'
import { buildExcludePathPrefixes } from '../../shared/quick-open/quick-open-filter'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'

const READ_CONCURRENCY = 16
const READ_TIMEOUT_MS = 2_000
const MAX_CACHED_REPOS = 32
const worktreePathsByAdminDir = new Map<string, { mtimeMs: number; paths: string[] }>()

/** Nested worktrees a text search leaves out: naming one in the include asks for it. */
export async function nestedWorktreesToSkip({
  rootPath,
  options: { includePattern = '' },
  wslDistroForOutput
}: {
  rootPath: string
  options: { includePattern?: string }
  wslDistroForOutput?: string
}): Promise<string[]> {
  // rg inside WSL sees other paths than Node does.
  if (wslDistroForOutput) {
    return []
  }
  const prefixes = await withTimeout(
    nestedWorktreePrefixes(rootPath).catch(() => []),
    READ_TIMEOUT_MS,
    []
  )
  const include = includePattern.replace(/\\(.)/gu, '$1').replace(/\s*,\s*/g, '/')
  return prefixes.filter((prefix) => !`/${include}/`.includes(`/${prefix}/`))
}

/** Root-relative folders of linked worktrees checked out inside `rootPath`, each a copy of the same repository. */
async function nestedWorktreePrefixes(rootPath: string): Promise<string[]> {
  const root = windowsFsPath(rootPath)
  const gitDir = await resolveGitDir(root)
  // A folder that only holds a bare repository has no files of its own, so its worktrees are the content.
  if (!(await stat(join(gitDir, 'index')).catch(() => null))) {
    return []
  }
  const commonDir = await readFile(join(gitDir, 'commondir'), 'utf8').then(
    (text) => resolve(gitDir, text.trim()),
    () => gitDir
  )
  const paths = await linkedWorktreePaths(join(commonDir, 'worktrees'))
  // Git records real paths, while the root may be reached through a link.
  const prefixes = [
    ...new Set([
      ...buildExcludePathPrefixes(root, paths),
      ...buildExcludePathPrefixes(await realpath(root), paths)
    ])
  ]
  const isWorktree = await mapWithConcurrency(prefixes, READ_CONCURRENCY, async (prefix) =>
    lstat(join(root, prefix, '.git')).then(
      (entry) => entry.isFile(),
      () => false
    )
  )
  return prefixes.filter((_, index) => isWorktree[index])
}

async function linkedWorktreePaths(adminDir: string): Promise<string[]> {
  const mtimeMs = await stat(adminDir).then(
    (entry) => entry.mtimeMs,
    () => null
  )
  if (mtimeMs === null) {
    return []
  }
  const cached = worktreePathsByAdminDir.get(adminDir)
  if (cached?.mtimeMs === mtimeMs) {
    return cached.paths
  }
  const names = await readdir(adminDir)
  const paths = await mapWithConcurrency(names, READ_CONCURRENCY, async (name) => {
    const entry = join(adminDir, name)
    const dotGit = await readFile(join(entry, 'gitdir'), 'utf8').catch(() => '')
    // Git 2.48+ may write it relative to the entry.
    return dotGit.trim() ? resolve(entry, dotGit.trim(), '..') : null
  })
  const found = paths.filter((path) => path !== null)
  if (worktreePathsByAdminDir.size >= MAX_CACHED_REPOS) {
    worktreePathsByAdminDir.clear()
  }
  worktreePathsByAdminDir.set(adminDir, { mtimeMs, paths: found })
  return found
}
