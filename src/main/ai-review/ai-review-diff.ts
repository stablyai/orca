import { randomUUID } from 'node:crypto'
import type { AiReviewRange } from '#shared/ai-review/ai-review-types'
import type { DiffReviewScope } from '#shared/file-review/diff-comment-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../git/command-runner/git-runtime-options'
import { getBranchCompare } from '../git/source-control/comparisons/branch-compare'
import { hidesLiveEdits } from './ai-review-hidden-edits'

const PATCH_MAX_BUFFER = 64 * 1024 * 1024
const HASH_BATCH = 100
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--find-renames']

export type AiReviewDiff = {
  files: string[]
  untracked: string[]
  patch: string
  /** Branch findings belong to the branch diff; uncommitted ones show for staged and unstaged files alike. */
  scope?: DiffReviewScope
  /** The tree oid a snapshot review covers. */
  treeOid?: string
  /** Blob ids of the untracked files, so edits to them change the run's diff hash. */
  untrackedBlobs?: string
  /** The live checkout a reviewer can read beyond the patch: HEAD, and for a branch review its uncommitted state. */
  liveState?: string
}

export class AiReviewDiffError extends Error {}

// `-z` output: names are neither quoted nor trimmed.
function paths(text: string): string[] {
  return text.split('\0').filter(Boolean)
}

async function git(
  cwd: string,
  args: string[],
  options: GitRuntimeOptions,
  stdin?: string
): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, {
    cwd,
    ...options,
    ...(stdin !== undefined ? { stdin } : {}),
    maxBuffer: PATCH_MAX_BUFFER,
    admissionTier: 'interactive'
  })
  return stdout
}

async function hasHead(cwd: string, options: GitRuntimeOptions): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'], options)
    return true
  } catch (error) {
    // Only an unborn branch means "no HEAD"; a broken or missing repository still fails here.
    await git(cwd, ['rev-parse', '--git-dir'], options).catch(() => {
      throw error
    })
    return false
  }
}

// Paths go as arguments, not stdin lines, so a name containing a newline stays one path.
async function hashUntracked(
  cwd: string,
  untracked: string[],
  options: GitRuntimeOptions
): Promise<string> {
  try {
    const blobs: string[] = []
    for (let i = 0; i < untracked.length; i += HASH_BATCH) {
      blobs.push(
        await git(cwd, ['hash-object', '--', ...untracked.slice(i, i + HASH_BATCH)], options)
      )
    }
    return blobs.join('')
  } catch {
    // Unhashable (e.g. a file removed meanwhile): a unique value keeps this diff from matching an earlier run.
    return `unhashed:${randomUUID()}`
  }
}

// Hashed rather than hardcoded: SHA-256 repositories name the empty tree differently.
async function emptyTree(cwd: string, options: GitRuntimeOptions): Promise<string> {
  return (await git(cwd, ['hash-object', '-t', 'tree', '--stdin'], options, '')).trim()
}

async function uncommittedDiff(cwd: string, options: GitRuntimeOptions): Promise<AiReviewDiff> {
  // An unborn branch has no HEAD; the working tree against an empty tree is the whole change.
  const base = (await hasHead(cwd, options)) ? 'HEAD' : await emptyTree(cwd, options)
  const [patch, names, untrackedList] = await Promise.all([
    git(cwd, ['diff', ...DIFF_FLAGS, base, '--'], options),
    git(cwd, ['diff', '--name-only', '-z', ...DIFF_FLAGS, base, '--'], options),
    git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'], options)
  ])
  const untracked = paths(untrackedList)
  return {
    files: paths(names),
    untracked,
    patch,
    untrackedBlobs: await hashUntracked(cwd, untracked, options),
    liveState: (await hidesLiveEdits(
      cwd,
      (args) => git(cwd, args, options),
      fileSystemReaches(cwd, options)
    ).catch(() => true))
      ? `unread:${randomUUID()}`
      : await headState(cwd, options)
  }
}

// Git in WSL can run in a POSIX path that this Windows process cannot stat.
function fileSystemReaches(cwd: string, options: GitRuntimeOptions): boolean {
  return !options.wslDistro || /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(cwd)
}

// Unreadable state gets a unique value, so the review runs instead of reusing an earlier one.
async function headState(cwd: string, options: GitRuntimeOptions): Promise<string> {
  return (await hasHead(cwd, options).catch(() => null)) === false
    ? 'unborn'
    : git(cwd, ['rev-parse', '--verify', 'HEAD'], options).catch(() => `unread:${randomUUID()}`)
}

// A branch reviewer runs in the live checkout, so its uncommitted and untracked files are evidence too.
async function branchLiveState(cwd: string, options: GitRuntimeOptions): Promise<string> {
  try {
    const live = await uncommittedDiff(cwd, options)
    return JSON.stringify([live.liveState, live.patch, live.untracked, live.untrackedBlobs])
  } catch {
    return `unread:${randomUUID()}`
  }
}

async function branchDiff(
  cwd: string,
  baseRef: string,
  options: GitRuntimeOptions
): Promise<AiReviewDiff> {
  const compare = await getBranchCompare(cwd, baseRef, options)
  const mergeBase = compare.summary.mergeBase
  if (!mergeBase) {
    throw new AiReviewDiffError(
      compare.summary.errorMessage ?? `Could not compare this branch with ${baseRef}.`
    )
  }
  const [patch, names] = await Promise.all([
    git(cwd, ['diff', ...DIFF_FLAGS, mergeBase, 'HEAD', '--'], options),
    git(cwd, ['diff', '--name-only', '-z', ...DIFF_FLAGS, mergeBase, 'HEAD', '--'], options)
  ])
  return {
    files: paths(names),
    untracked: [],
    patch,
    scope: 'branch',
    liveState: await branchLiveState(cwd, options)
  }
}

async function commitParent(
  cwd: string,
  commit: string,
  options: GitRuntimeOptions
): Promise<string> {
  // The raw header, since a shallow clone hides a boundary commit's parent from rev-list.
  const header = (await git(cwd, ['cat-file', 'commit', commit], options)).split('\n\n')[0]
  const parent = /^parent ([0-9a-f]+)$/m.exec(header)?.[1]
  if (!parent) {
    return emptyTree(cwd, options)
  }
  await git(cwd, ['cat-file', '-e', `${parent}^{commit}`], options).catch(() => {
    throw new AiReviewDiffError(
      `The parent of ${commit} is not in this clone. Fetch more history to review this commit.`
    )
  })
  return parent
}

async function snapshotDiff(
  cwd: string,
  treeish: string,
  base: string | undefined,
  options: GitRuntimeOptions
): Promise<AiReviewDiff> {
  let treeOid: string
  try {
    treeOid = (await git(cwd, ['rev-parse', '--verify', `${treeish}^{tree}`], options)).trim()
  } catch {
    throw new AiReviewDiffError(`Snapshot ${treeish} is not in this repository.`)
  }
  // Tags and other names of a commit resolve to it; a bare tree has no commit.
  const commit = await git(
    cwd,
    ['rev-parse', '--verify', '--quiet', `${treeish}^{commit}`],
    options
  )
    .then((out) => out.trim())
    .catch(() => '')
  // A commit is reviewed against its parent (a root commit against an empty tree); a captured tree against HEAD.
  const from = base ?? (commit ? await commitParent(cwd, commit, options) : 'HEAD')
  const [patch, names] = await Promise.all([
    git(cwd, ['diff', ...DIFF_FLAGS, from, treeOid, '--'], options),
    git(cwd, ['diff', '--name-only', '-z', ...DIFF_FLAGS, from, treeOid, '--'], options)
  ])
  return { files: paths(names), untracked: [], patch, treeOid }
}

export async function collectAiReviewDiff(
  cwd: string,
  range: AiReviewRange,
  options: GitRuntimeOptions
): Promise<AiReviewDiff> {
  const diff =
    range.kind === 'branch'
      ? await branchDiff(cwd, range.baseRef, options)
      : range.kind === 'snapshot'
        ? await snapshotDiff(cwd, range.treeish, range.base, options)
        : await uncommittedDiff(cwd, options)
  if (diff.files.length === 0 && diff.untracked.length === 0) {
    throw new AiReviewDiffError(
      range.kind === 'branch'
        ? `No changes on this branch compared with ${range.baseRef}.`
        : range.kind === 'snapshot'
          ? `Snapshot ${range.treeish} has no changes to review.`
          : 'No uncommitted changes to review.'
    )
  }
  return diff
}
