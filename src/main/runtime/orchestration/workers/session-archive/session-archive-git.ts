import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { SESSION_ARCHIVE_BUNDLE_FILE } from './session-archive-manifest'

// Untracked files that look like credentials stay on the host, as a cloud handoff leaves them.
const SECRET_GLOBS = ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*.p12', '**/*.tfvars']
const MAX_UNTRACKED_FILE_BYTES = 20 * 1024 * 1024
const MAX_BUNDLE_BYTES = 500 * 1024 * 1024
// Git has no identity in a fresh pod; the snapshot commit never leaves the archive under it.
const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Orca',
  GIT_AUTHOR_EMAIL: 'orca@localhost',
  GIT_COMMITTER_NAME: 'Orca',
  GIT_COMMITTER_EMAIL: 'orca@localhost'
}
const MAX_BRANCH_SUFFIX = 50

export type PackedRepo = {
  branch: string | null
  head: string
  base: { ref: string | null; sha: string | null }
  snapshot: string | null
  /** The snapshot's tree, or the head's: equal trees mean nothing changed since the last turn. */
  tree: string
  bundled: boolean
  excluded: string[]
  /** Submodules and LFS objects are not carried; the resumed agent is told. */
  uncarried: string[]
}

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, { cwd, ...(env ? { env } : {}) })
  return String(stdout).trim()
}

async function gitOrNull(cwd: string, args: string[]): Promise<string | null> {
  try {
    const out = await git(cwd, args)
    return out === '' ? null : out
  } catch {
    return null
  }
}

function gitSucceeds(cwd: string, args: string[]): Promise<boolean> {
  return git(cwd, args).then(
    () => true,
    () => false
  )
}

/**
 * The fast part of a pack, run while the agent rests: HEAD, the base it is cut against, and a
 * snapshot commit of the uncommitted and untracked work made in a private index. HEAD, the index
 * and the working tree are left as they were.
 */
export async function captureWorktree(
  cwd: string,
  staging: string,
  baseRef: string | null
): Promise<PackedRepo> {
  const head = await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])
  const branch = await gitOrNull(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const baseSha = baseRef
    ? await gitOrNull(cwd, ['merge-base', '--end-of-options', head, baseRef])
    : null
  const { snapshot, tree, excluded } = await snapshotWorkingTree(cwd, staging, head)
  return {
    branch,
    head,
    base: { ref: baseRef, sha: baseSha },
    snapshot,
    tree,
    bundled: snapshot !== null || baseSha !== head,
    excluded,
    uncarried: await uncarriedContent(cwd)
  }
}

/** Writes `<staging>/repo.bundle` for a capture: the commits since its base plus its snapshot. */
export async function bundleCapture(cwd: string, staging: string, repo: PackedRepo): Promise<void> {
  if (!repo.bundled) {
    return
  }
  const namespace = `refs/orca/session-archive/${randomUUID()}`
  const refs = [`${namespace}/head`, ...(repo.snapshot ? [`${namespace}/snapshot`] : [])]
  try {
    await git(cwd, ['update-ref', `${namespace}/head`, repo.head])
    if (repo.snapshot) {
      await git(cwd, ['update-ref', `${namespace}/snapshot`, repo.snapshot])
    }
    const bundlePath = join(staging, SESSION_ARCHIVE_BUNDLE_FILE)
    const basis = repo.base.sha ? [`^${repo.base.sha}`] : []
    await git(cwd, ['bundle', 'create', bundlePath, ...refs, ...basis])
    if ((await stat(bundlePath)).size > MAX_BUNDLE_BYTES) {
      throw new Error('The worktree bundle is larger than the session archive allows.')
    }
  } finally {
    await deleteRefs(cwd, namespace)
  }
}

async function snapshotWorkingTree(
  cwd: string,
  staging: string,
  head: string
): Promise<{ snapshot: string | null; tree: string; excluded: string[] }> {
  const env = { ...process.env, GIT_INDEX_FILE: join(staging, '.snapshot-index') }
  try {
    await git(cwd, ['read-tree', head], env)
    const large = await largeUntrackedFiles(cwd)
    const secrets = await listUntracked(
      cwd,
      SECRET_GLOBS.map((glob) => `:(glob)${glob}`)
    )
    const excluded = [...large, ...secrets]
    const skip = excluded.map((path) => `:(exclude,literal)${path}`)
    await git(cwd, ['add', '-A', '--', '.', ...skip], env)
    const tree = await git(cwd, ['write-tree'], env)
    const headTree = await git(cwd, ['rev-parse', `${head}^{tree}`])
    if (tree === headTree) {
      return { snapshot: null, tree, excluded }
    }
    const snapshot = await git(
      cwd,
      ['commit-tree', tree, '-p', head, '-m', 'Orca session snapshot'],
      { ...env, ...SNAPSHOT_IDENTITY }
    )
    return { snapshot, tree, excluded }
  } finally {
    await rm(env.GIT_INDEX_FILE, { force: true })
  }
}

async function listUntracked(cwd: string, pathspecs: string[] = []): Promise<string[]> {
  const listed = await gitOrNull(cwd, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    ...pathspecs
  ])
  return listed ? listed.split('\0').filter(Boolean) : []
}

async function largeUntrackedFiles(cwd: string): Promise<string[]> {
  const large: string[] = []
  for (const path of await listUntracked(cwd)) {
    const size = await stat(join(cwd, path)).then(
      (info) => info.size,
      () => 0
    )
    if (size > MAX_UNTRACKED_FILE_BYTES) {
      large.push(path)
    }
  }
  return large
}

async function uncarriedContent(cwd: string): Promise<string[]> {
  const notes: string[] = []
  if (await gitOrNull(cwd, ['config', '--file', '.gitmodules', '--get-regexp', 'path'])) {
    notes.push('git submodules (check them out again)')
  }
  if (await gitOrNull(cwd, ['grep', '--no-index', '-l', 'filter=lfs', '--', '.gitattributes'])) {
    notes.push('Git LFS objects (run git lfs pull)')
  }
  return notes
}

/**
 * Before the worktree exists: brings the archived commits into the target repo and makes a new
 * local branch at the archived head, so the worktree checks it out and its setup runs on that tree.
 * Returns the branch name: the archived one unless a local branch already has it.
 */
export async function prepareRestoreBranch(
  repoPath: string,
  turnDir: string,
  repo: PackedRepo,
  fallbackName: string
): Promise<string> {
  if (repo.base.sha && !(await hasCommit(repoPath, repo.base.sha))) {
    // The base lives on the remote; a host that never fetched it cannot apply the bundle.
    await git(repoPath, ['fetch', '--quiet', 'origin'])
  }
  const namespace = `refs/orca-restore/${randomUUID()}`
  try {
    if (repo.bundled) {
      const bundle = join(turnDir, SESSION_ARCHIVE_BUNDLE_FILE)
      await git(repoPath, ['bundle', 'verify', bundle])
      await git(repoPath, ['fetch', '--quiet', '--no-tags', bundle, `+refs/orca/*:${namespace}/*`])
    }
    if (!(await hasCommit(repoPath, repo.head))) {
      throw new Error('The archived head commit could not be brought into this repository.')
    }
    const branch = await freeBranchName(repoPath, repo.branch ?? fallbackName)
    await git(repoPath, ['branch', '--no-track', '--end-of-options', branch, repo.head])
    return branch
  } finally {
    await deleteRefs(repoPath, namespace)
  }
}

/** Lays the archived uncommitted work onto a worktree checked out at the archived head. */
export async function applySnapshot(cwd: string, repo: PackedRepo): Promise<void> {
  const head = await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])
  if (head !== repo.head) {
    throw new Error('The restored worktree is not at the archived head.')
  }
  if (repo.snapshot) {
    // Two-tree read-tree moves the working tree to the snapshot; the mixed reset keeps it as changes.
    await git(cwd, ['read-tree', '-u', '-m', '--end-of-options', repo.head, repo.snapshot])
    await git(cwd, ['reset', '-q'])
  }
}

function hasCommit(cwd: string, sha: string): Promise<boolean> {
  // `cat-file -e` answers by exit status alone.
  return gitSucceeds(cwd, ['cat-file', '-e', `${sha}^{commit}`])
}

const RESUMED_SUFFIX = /-resumed-\d+$/

/** The branch a restore names from: a worker moved before keeps one counter, not a chain of them. */
export function restoreBranchBase(branch: string): string {
  return branch.replace(RESUMED_SUFFIX, '') || branch
}

async function freeBranchName(repoPath: string, wanted: string): Promise<string> {
  const base = restoreBranchBase(wanted)
  for (let attempt = 0; attempt <= MAX_BRANCH_SUFFIX; attempt += 1) {
    const name = attempt === 0 ? base : `${base}-resumed-${attempt}`
    const valid = await gitSucceeds(repoPath, ['check-ref-format', '--branch', name])
    const taken = await gitSucceeds(repoPath, ['show-ref', '--verify', '-q', `refs/heads/${name}`])
    if (valid && !taken) {
      return name
    }
  }
  throw new Error(`No free branch name near ${wanted} in this repository.`)
}

async function deleteRefs(cwd: string, namespace: string): Promise<void> {
  const lines = await gitOrNull(cwd, ['for-each-ref', '--format=delete %(refname)', namespace])
  if (lines) {
    await gitExecFileAsync(['update-ref', '--stdin'], { cwd, stdin: `${lines}\n` }).catch(
      () => undefined
    )
  }
}

/** Removes a restore branch nothing checked out yet; a branch in use stays. */
export async function deleteRestoreBranch(repoPath: string, branch: string): Promise<void> {
  await gitOrNull(repoPath, ['branch', '-D', '--end-of-options', branch])
}

/**
 * A worktree an earlier try of the same restore made: named `name`, at the archived head, with the
 * archived work already laid on it or not. A resent move reuses it instead of making another.
 */
export async function findRestoredWorktree(
  repoPath: string,
  name: string,
  repo: Pick<PackedRepo, 'head' | 'branch'>
): Promise<{ path: string; branch: string; dirty: boolean } | null> {
  const { head } = repo
  // Only a branch a restore makes: the archived name's base, bare or with one -resumed-<n> suffix.
  const base = repo.branch === null ? null : restoreBranchBase(repo.branch)
  const restoreBranch = (branch: string): boolean =>
    base === null || restoreBranchBase(branch) === base
  const listed = await gitOrNull(repoPath, ['worktree', 'list', '--porcelain'])
  for (const entry of (listed ?? '').split('\n\n')) {
    const fields = new Map(
      entry.split('\n').map((line) => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)])
    )
    const path = fields.get('worktree')
    const branch = fields.get('branch')?.replace(/^refs\/heads\//, '')
    if (
      path &&
      branch &&
      restoreBranch(branch) &&
      fields.get('HEAD') === head &&
      path.split(/[\\/]/).pop() === name
    ) {
      const status = await gitOrNull(path, ['status', '--porcelain'])
      return { path, branch, dirty: status !== null }
    }
  }
  return null
}

/** The remote default branch a worktree's commits are cut against, so a bundle holds only its own work. */
export async function defaultBaseRef(cwd: string): Promise<string | null> {
  const remoteHead = await gitOrNull(cwd, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])
  if (remoteHead && remoteHead !== 'origin/HEAD') {
    return remoteHead
  }
  const main = await gitOrNull(cwd, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main'])
  return main ? 'origin/main' : null
}
