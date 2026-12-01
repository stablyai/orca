import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, posix, relative, resolve, sep } from 'node:path'

/**
 * Repository scan for `git.workspaceRepos` (plan DP-20261129-09 REQ-005).
 *
 * Why a host-side scan: the plugin cannot read a workspace that lives on another machine, and a
 * worker that walked the filesystem itself would need the same data three times over. The scan is
 * filesystem-only — no `git` subprocess — so it costs one directory walk and stays correct for
 * nested repositories the Orca catalog does not manage.
 */

/** Directories never entered: content noise, and the two names every project keeps out of Git. */
const IGNORED_DIRECTORIES = new Set(['node_modules', '.tmp'])

/** Deepest repository level: the root is 0, so repositories at levels 1–3 are still found. */
export const WORKSPACE_REPO_MAX_DEPTH = 3

export type ScannedWorkspaceRepo = {
  /** Root-relative path with `/` separators; `''` is the root repository itself. */
  relPath: string
  name: string
  branch: string | null
  head: string | null
}

/** A directory name is skipped when it is one of the ignored names or a dot directory. */
function isIgnoredDirectory(name: string): boolean {
  return IGNORED_DIRECTORIES.has(name) || name.startsWith('.')
}

/**
 * Whether `path` is a Git work directory: a `.git` directory, or a `.git` file pointing at a
 * linked worktree or submodule gitdir. Both share the same shape here; the difference only matters
 * to Git itself.
 */
async function isGitDirectory(dir: string): Promise<boolean> {
  try {
    const info = await stat(join(dir, '.git'))
    return info.isDirectory() || info.isFile()
  } catch {
    return false
  }
}

/** The checked-out branch and HEAD, or nulls when this repository's gitdir cannot be read. */
async function readRepoHead(dir: string): Promise<{ branch: string | null; head: string | null }> {
  try {
    return await readBranchAndHead(await gitDirOf(dir))
  } catch {
    // A `.git` that vanished or cannot be read loses its own metadata, never the whole scan.
    return { branch: null, head: null }
  }
}

/** The checked-out branch and HEAD of a gitdir, from its files; nulls when neither can be read. */
async function readBranchAndHead(
  gitDir: string
): Promise<{ branch: string | null; head: string | null }> {
  const head = await readFile(join(gitDir, 'HEAD'), 'utf8').catch(() => null)
  if (head === null) {
    return { branch: null, head: null }
  }
  const text = head.trim()
  if (text.startsWith('ref: ')) {
    const ref = text.slice('ref: '.length)
    return { branch: ref.replace(/^refs\/heads\//, ''), head: await readRefValue(gitDir, ref) }
  }
  // Detached HEAD: the file is the commit itself.
  return { branch: null, head: text || null }
}

/** Where a gitdir keeps its refs: its own when standalone, the common one for a linked worktree. */
async function refsGitDirOf(gitDir: string): Promise<string> {
  const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null)
  return common === null ? gitDir : resolve(gitDir, common.trim())
}

/** A loose ref value, else the packed-refs line for it. */
async function readRefValue(gitDir: string, ref: string): Promise<string | null> {
  const refsGitDir = await refsGitDirOf(gitDir)
  const loose = await readFile(join(refsGitDir, ref), 'utf8').catch(() => null)
  if (loose !== null) {
    return loose.trim() || null
  }
  const packed = await readFile(join(refsGitDir, 'packed-refs'), 'utf8').catch(() => null)
  if (packed === null) {
    return null
  }
  for (const line of packed.split('\n')) {
    if (line.startsWith('#') || line.startsWith('^')) {
      continue
    }
    const [sha, name] = line.split(' ')
    if (name === ref && sha) {
      return sha
    }
  }
  return null
}

/** The gitdir a work directory uses: its `.git` directory, or the target a `.git` file names. */
async function gitDirOf(dir: string): Promise<string> {
  const dotGit = join(dir, '.git')
  const info = await stat(dotGit)
  if (info.isDirectory()) {
    return dotGit
  }
  const text = await readFile(dotGit, 'utf8')
  const match = /^gitdir:\s*(.+)$/m.exec(text.trim())
  return match ? resolve(dir, match[1].trim()) : dotGit
}

/**
 * Scan a workspace root for Git repositories, the root included, down to
 * {@link WORKSPACE_REPO_MAX_DEPTH} levels.
 *
 * @throws when the root is not a directory — a vanished workspace is an error, never an empty list
 */
export async function scanWorkspaceRepos(rootPath: string): Promise<ScannedWorkspaceRepo[]> {
  const rootInfo = await stat(rootPath).catch(() => null)
  if (!rootInfo?.isDirectory()) {
    throw new Error('workspace root is not a directory')
  }
  const found: ScannedWorkspaceRepo[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: rootPath, depth: 0 }]
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!
    if (await isGitDirectory(dir)) {
      const { branch, head } = await readRepoHead(dir)
      const relPath = toPosixRelative(rootPath, dir)
      found.push({ relPath, name: posix.basename(relPath) || lastSegment(rootPath), branch, head })
      // Keep walking: a repository nested inside another (a vendored checkout, a submodule, a
      // monorepo of separate repositories) is its own workspace-reachable repository.
    }
    if (depth >= WORKSPACE_REPO_MAX_DEPTH) {
      continue
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || isIgnoredDirectory(entry.name)) {
        continue
      }
      queue.push({ dir: join(dir, entry.name), depth: depth + 1 })
    }
  }
  return found
}

/** Workspace-relative path with `/` separators, as every plugin-facing path is written. */
function toPosixRelative(rootPath: string, dir: string): string {
  const rel = relative(rootPath, dir)
  return sep === '/' ? rel : rel.split(sep).join('/')
}

/** The root directory's own name, used when the root repository's relative path is empty. */
function lastSegment(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  // Why the platform basename: the root is a native path, so `C:\work\repo` has a `\` separator.
  return basename(trimmed) || trimmed
}
