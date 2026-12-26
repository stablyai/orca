import { resolveGitMetadataPath } from '../../../shared/git/metadata/git-metadata-path'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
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
    // lstat: a `.git` symlink can point anywhere on disk, and its target's refs would then be
    // reported as this workspace's. Git does not treat such a link as a work directory either.
    const info = await lstat(join(dir, '.git'))
    return info.isDirectory() || info.isFile()
  } catch {
    return false
  }
}

/** Whether `path` is a directory; a missing or unreadable path is not. */
async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null)
  return info?.isDirectory() === true
}

/** Text of a regular file; a FIFO or device would block `readFile` and hold a threadpool thread. */
async function readRegularFile(path: string): Promise<string | null> {
  const info = await stat(path).catch(() => null)
  return info?.isFile() ? readFile(path, 'utf8').catch(() => null) : null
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
  // A reftable repository writes only a compatibility HEAD (`ref: refs/heads/.invalid`) for older
  // Git versions; the real refs live in the reftable database, out of reach of these file reads.
  if (await isDirectory(join(await refsGitDirOf(gitDir), 'reftable'))) {
    return { branch: null, head: null }
  }
  // A FIFO where a Git metadata file belongs would block the read forever; only regular files
  // (or symlinks to them) are read. `stat` follows a symlink, as Git itself resolves them.
  const headPath = join(gitDir, 'HEAD')
  const head = await readRegularFile(headPath)
  if (head === null) {
    return { branch: null, head: null }
  }
  const text = head.trim()
  if (text.startsWith('ref: ')) {
    const ref = text.slice('ref: '.length)
    // A HEAD naming anything but a ref inside this repository's refs/ is not a branch to report.
    if (!isSafeRefName(ref)) {
      return { branch: null, head: null }
    }
    return { branch: ref.replace(/^refs\/heads\//, ''), head: await readRefValue(gitDir, ref) }
  }
  // Detached HEAD: the file is the commit itself, and only an object id is one.
  return { branch: null, head: isGitObjectId(text) ? text : null }
}

/** A full SHA-1 or SHA-256 object id; anything else is not a commit a detached HEAD can name. */
function isGitObjectId(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
}

/** A HEAD `ref:` value that may be read below `refs/`: a relative ref name with no way out. */
function isSafeRefName(ref: string): boolean {
  if (!ref.startsWith('refs/') || ref.includes('..') || ref.includes('\\')) {
    return false
  }
  for (let index = 0; index < ref.length; index += 1) {
    const code = ref.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) {
      return false
    }
  }
  return true
}

/** Where a gitdir keeps its refs: its own when standalone, the common one for a linked worktree. */
async function refsGitDirOf(gitDir: string): Promise<string> {
  const common = await readRegularFile(join(gitDir, 'commondir'))
  if (common === null) {
    return gitDir
  }
  const resolved = resolveGitMetadataPath(gitDir, common)
  if (!resolved) {
    throw new Error('Invalid commondir')
  }
  return resolved
}

/** Deepest symbolic-ref chain followed; a longer chain or a cycle is not a commit and answers null. */
const MAX_SYMBOLIC_REF_DEPTH = 10

/**
 * One loose ref value, else the packed-refs line for it. Only a ref below `refs/` is read, and the
 * value may still be a `ref: <target>` line: callers resolve the chain, this function only reads.
 */
async function readRefFile(refsGitDir: string, ref: string): Promise<string | null> {
  const refsRoot = join(refsGitDir, 'refs')
  const refPath = resolve(refsGitDir, ref)
  // The name check already rules out traversal; re-checking the resolved path keeps the read below
  // refs/ even if the two checks ever drift apart.
  if (!refPath.startsWith(`${refsRoot}${sep}`)) {
    return null
  }
  const loose = await readRegularFile(refPath)
  if (loose !== null) {
    return loose.trim() || null
  }
  const packed = await readRegularFile(join(refsGitDir, 'packed-refs'))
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

/** A ref's commit id: loose or packed, following `ref:` chains within a depth and cycle bound. */
async function readRefValue(gitDir: string, ref: string): Promise<string | null> {
  const refsGitDir = await refsGitDirOf(gitDir)
  const visited = new Set<string>()
  let current = ref
  while (visited.size < MAX_SYMBOLIC_REF_DEPTH) {
    // Every hop is checked, not only HEAD's: a symbolic ref may also point outside refs/.
    if (!isSafeRefName(current) || visited.has(current)) {
      return null
    }
    visited.add(current)
    const value = await readRefFile(refsGitDir, current)
    if (value === null) {
      return null
    }
    if (!value.startsWith('ref: ')) {
      // A ref file may be a symlink to any file on disk; only a value shaped like the commit id
      // Git writes is reported, so external content can never ride back as `head`.
      return isGitObjectId(value) ? value : null
    }
    current = value.slice('ref: '.length).trim()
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
  const text = await readRegularFile(dotGit)
  const gitDir = text?.startsWith('gitdir:') && resolveGitMetadataPath(dir, text.slice(7))
  if (!gitDir) {
    throw new Error('Invalid gitdir')
  }
  return gitDir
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
  // Why the real path: the root can itself be a symlink to the checkout (a linked workspace), and
  // the per-entry `lstat` guard below would reject the link this scan was asked to read.
  const root = await realpath(rootPath)
  // One trailing separator, so a filesystem root (`/`, `C:\`) still prefixes its own children.
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`
  const found: ScannedWorkspaceRepo[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const { dir, depth } = queue[cursor]
    // lstat, not stat: a path queued as a directory can be replaced with a symlink before it is
    // read, and following that link would scan a directory outside the workspace.
    const info = await lstat(dir).catch(() => null)
    if (!info?.isDirectory()) {
      continue
    }
    // lstat only checks the final component: an ancestor swapped for a symlink after its listing
    // still reports a directory here. Resolving the path and refusing anything outside the root's
    // real path keeps that swap from reading a repository the workspace does not contain.
    const real = await realpath(dir).catch(() => null)
    if (real === null || (real !== root && !real.startsWith(rootPrefix))) {
      continue
    }
    if (await isGitDirectory(dir)) {
      const { branch, head } = await readRepoHead(dir)
      const relPath = toPosixRelative(root, dir)
      found.push({ relPath, name: posix.basename(relPath) || lastSegment(root), branch, head })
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
  // readdir order varies by platform and filesystem; sorting keeps the answer and its revision stable.
  found.sort((left, right) =>
    left.relPath < right.relPath ? -1 : left.relPath > right.relPath ? 1 : 0
  )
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
