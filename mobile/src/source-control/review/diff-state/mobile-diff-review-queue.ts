import { compareFileNames } from '#shared/file-listing/file-name-sort'
import type { Translate } from '../../../i18n/mobile-i18n'
import type {
  DiffComment,
  DiffReviewScope,
  MobileDiffReviewState
} from '#shared/file-review/diff-comment-types'
import type {
  MobileGitBranchChangeEntry,
  MobileGitChangedFile
} from '../../branches/git-compare-reply-schema'
import {
  isMobileGitDiscardableEntry,
  isMobileGitStageableEntry,
  isMobileGitUnstageableEntry
} from '../../changes/mobile-git-status'
import type * as GitStatus from '#shared/git/status/git-status-types'
import type { MobileGitStatusEntry } from '../../git/git-status-reply-schema'
import {
  buildMobileDiffIdentity,
  didMobileDiffReviewFileChangeSinceReview,
  isMobileDiffReviewFileReviewed
} from './mobile-diff-review-state'

// The screen walks one section: uncommitted, staged, committed on the branch, or one commit's files.
export type MobileDiffReviewSection = DiffReviewScope | 'commit'
export type MobileDiffReviewQueueFilter = 'all' | MobileDiffReviewSection

export function mobileDiffReviewItemSubtitle(scope: MobileDiffReviewSection, t: Translate): string {
  switch (scope) {
    case 'staged':
      return t('session.diffReviewQueue.staged', 'Staged')
    case 'branch':
      return t('session.diffReviewQueue.committedOnBranch', 'Committed on branch')
    case 'commit':
      return t('session.diffReviewQueue.inCommit', 'In this commit')
    case 'unstaged':
      return t('session.diffReviewQueue.unstaged', 'Unstaged')
  }
}

export type MobileDiffReviewQueueItem = {
  key: string
  scope: MobileDiffReviewSection
  area: GitStatus.GitStagingArea | 'branch' | 'commit'
  filePath: string
  oldPath?: string
  status: GitStatus.GitFileStatus
  /** A staged file edited again, so its working file is not what was staged. */
  changedSinceStaged: boolean
  title: string
  added?: number
  removed?: number
  canStage: boolean
  canUnstage: boolean
  canDiscard: boolean
  isGeneratedOrLockFile: boolean
  diffIdentity: string
  noteCount: number
  unsentNoteCount: number
  staleNoteCount: number
  reviewedAt?: number
  isReviewed: boolean
  changedSinceReview: boolean
}

type BuildMobileDiffReviewQueueInput = {
  worktreeId: string
  statusEntries: readonly MobileGitStatusEntry[]
  branchEntries: readonly MobileGitBranchChangeEntry[]
  branchHeadOid?: string | null
  branchMergeBase?: string | null
  /** A commit's files, read-only: no notes, no viewed state. */
  commitEntries?: readonly MobileGitChangedFile[]
  comments: readonly DiffComment[]
  reviewState: MobileDiffReviewState
}

const SCOPE_SORT_ORDER: Record<MobileDiffReviewSection, number> = {
  unstaged: 0,
  staged: 1,
  branch: 2,
  commit: 3
}

function scopeForStatusArea(area: GitStatus.GitStagingArea): DiffReviewScope {
  return area === 'staged' ? 'staged' : 'unstaged'
}

export function createMobileDiffReviewFileKey(
  scope: MobileDiffReviewSection,
  area: MobileDiffReviewQueueItem['area'],
  filePath: string,
  oldPath?: string
): string {
  return [scope, area, oldPath ?? '', filePath].join('\0')
}

function statusEntryIdentity(entry: MobileGitStatusEntry, scope: DiffReviewScope): string {
  return buildMobileDiffIdentity([
    scope,
    entry.area ?? '',
    entry.status,
    entry.oldPath ?? '',
    entry.path,
    String(entry.added ?? ''),
    String(entry.removed ?? ''),
    entry.conflictStatus ?? '',
    // Why: restaging or index rewrites can keep line counts; omit when absent so older hosts keep the count-only identity.
    ...(entry.indexOid ? [entry.indexOid] : [])
  ])
}

function branchEntryIdentity(
  entry: MobileGitBranchChangeEntry,
  branchHeadOid: string | null | undefined,
  branchMergeBase: string | null | undefined
): string {
  return buildMobileDiffIdentity([
    'branch',
    branchMergeBase ?? '',
    branchHeadOid ?? '',
    entry.status,
    entry.oldPath ?? '',
    entry.path,
    String(entry.added ?? ''),
    String(entry.removed ?? '')
  ])
}

function isGeneratedOrLockFile(filePath: string): boolean {
  const normalized = filePath.toLowerCase()
  return (
    normalized.endsWith('package-lock.json') ||
    normalized.endsWith('pnpm-lock.yaml') ||
    normalized.endsWith('yarn.lock') ||
    normalized.endsWith('bun.lockb') ||
    normalized.endsWith('.lock') ||
    /(?:^|\/)(?:dist|coverage)\//.test(normalized) ||
    // Nested only: a root build/ is often authored source.
    normalized.includes('/build/') ||
    normalized.endsWith('.generated.ts') ||
    normalized.endsWith('.generated.tsx')
  )
}

export function mobileDiffReviewCommentMatchesItem(
  comment: DiffComment,
  item: Pick<MobileDiffReviewQueueItem, 'filePath' | 'oldPath' | 'scope' | 'diffIdentity'>
): boolean {
  // Notes belong to the worktree's changes; a past commit's files carry none.
  if (
    item.scope === 'commit' ||
    comment.source === 'markdown' ||
    comment.filePath !== item.filePath
  ) {
    return false
  }
  if (comment.scope !== undefined && comment.scope !== item.scope) {
    return false
  }
  if (comment.oldPath !== undefined && comment.oldPath !== item.oldPath) {
    return false
  }
  return true
}

function queueNoteCounts(
  item: Pick<MobileDiffReviewQueueItem, 'filePath' | 'oldPath' | 'scope' | 'diffIdentity'>,
  comments: readonly DiffComment[]
): { noteCount: number; unsentNoteCount: number; staleNoteCount: number } {
  let noteCount = 0
  let unsentNoteCount = 0
  let staleNoteCount = 0
  for (const comment of comments) {
    if (!mobileDiffReviewCommentMatchesItem(comment, item)) {
      continue
    }
    noteCount += 1
    if (comment.sentAt === undefined) {
      unsentNoteCount += 1
    }
    // The list has no file contents, so it leaves out the open file's content staleness.
    if (comment.diffIdentity !== undefined && comment.diffIdentity !== item.diffIdentity) {
      staleNoteCount += 1
    }
  }
  return { noteCount, unsentNoteCount, staleNoteCount }
}

type PlaceableStatusEntry = MobileGitStatusEntry & { area: GitStatus.GitStagingArea }

function isPlaceableStatusEntry(entry: MobileGitStatusEntry): entry is PlaceableStatusEntry {
  return entry.area !== undefined
}

function statusEntryToQueueItem(
  entry: PlaceableStatusEntry,
  unstagedPaths: ReadonlySet<string>,
  comments: readonly DiffComment[],
  reviewState: MobileDiffReviewState
): MobileDiffReviewQueueItem {
  const scope = scopeForStatusArea(entry.area)
  const key = createMobileDiffReviewFileKey(scope, entry.area, entry.path, entry.oldPath)
  const diffIdentity = statusEntryIdentity(entry, scope)
  const reviewFileState = reviewState.files[key]
  const counts = queueNoteCounts(
    { filePath: entry.path, oldPath: entry.oldPath, scope, diffIdentity },
    comments
  )
  return {
    key,
    scope,
    area: entry.area,
    filePath: entry.path,
    oldPath: entry.oldPath,
    status: entry.status,
    changedSinceStaged: scope === 'staged' && unstagedPaths.has(entry.path),
    title: entry.path,
    added: entry.added,
    removed: entry.removed,
    canStage: isMobileGitStageableEntry(entry),
    canUnstage: isMobileGitUnstageableEntry(entry),
    canDiscard: isMobileGitDiscardableEntry(entry),
    isGeneratedOrLockFile: isGeneratedOrLockFile(entry.path),
    diffIdentity,
    ...counts,
    reviewedAt: reviewFileState?.reviewedAt,
    isReviewed: isMobileDiffReviewFileReviewed(reviewFileState, diffIdentity),
    changedSinceReview: didMobileDiffReviewFileChangeSinceReview(reviewFileState, diffIdentity)
  }
}

function branchEntryToQueueItem(
  entry: MobileGitBranchChangeEntry,
  input: BuildMobileDiffReviewQueueInput,
  comments: readonly DiffComment[]
): MobileDiffReviewQueueItem {
  const scope: DiffReviewScope = 'branch'
  const key = createMobileDiffReviewFileKey(scope, 'branch', entry.path, entry.oldPath)
  const diffIdentity = branchEntryIdentity(entry, input.branchHeadOid, input.branchMergeBase)
  const reviewFileState = input.reviewState.files[key]
  const counts = queueNoteCounts(
    { filePath: entry.path, oldPath: entry.oldPath, scope, diffIdentity },
    comments
  )
  return {
    key,
    scope,
    area: 'branch',
    filePath: entry.path,
    oldPath: entry.oldPath,
    status: entry.status,
    changedSinceStaged: false,
    title: entry.path,
    added: entry.added,
    removed: entry.removed,
    canStage: false,
    canUnstage: false,
    canDiscard: false,
    isGeneratedOrLockFile: isGeneratedOrLockFile(entry.path),
    diffIdentity,
    ...counts,
    reviewedAt: reviewFileState?.reviewedAt,
    isReviewed: isMobileDiffReviewFileReviewed(reviewFileState, diffIdentity),
    changedSinceReview: didMobileDiffReviewFileChangeSinceReview(reviewFileState, diffIdentity)
  }
}

function commitEntryToQueueItem(entry: MobileGitChangedFile): MobileDiffReviewQueueItem {
  return {
    key: createMobileDiffReviewFileKey('commit', 'commit', entry.path, entry.oldPath),
    scope: 'commit',
    area: 'commit',
    filePath: entry.path,
    oldPath: entry.oldPath,
    status: entry.status ?? 'modified',
    changedSinceStaged: false,
    title: entry.path,
    added: entry.added,
    removed: entry.removed,
    canStage: false,
    canUnstage: false,
    canDiscard: false,
    isGeneratedOrLockFile: isGeneratedOrLockFile(entry.path),
    diffIdentity: '',
    noteCount: 0,
    unsentNoteCount: 0,
    staleNoteCount: 0,
    isReviewed: false,
    changedSinceReview: false
  }
}

export function buildMobileDiffReviewQueue(
  input: BuildMobileDiffReviewQueueInput
): MobileDiffReviewQueueItem[] {
  const commentsByPath = new Map<string, DiffComment[]>()
  for (const comment of input.comments) {
    const comments = commentsByPath.get(comment.filePath) ?? []
    comments.push(comment)
    commentsByPath.set(comment.filePath, comments)
  }
  const unstagedPaths = new Set(
    input.statusEntries.filter(({ area }) => area === 'unstaged').map(({ path }) => path)
  )
  const queue = [
    ...input.statusEntries
      .filter(isPlaceableStatusEntry)
      .map((entry) =>
        statusEntryToQueueItem(
          entry,
          unstagedPaths,
          commentsByPath.get(entry.path) ?? [],
          input.reviewState
        )
      ),
    ...input.branchEntries.map((entry) =>
      branchEntryToQueueItem(entry, input, commentsByPath.get(entry.path) ?? [])
    ),
    ...(input.commitEntries ?? []).map(commitEntryToQueueItem)
  ]
  queue.sort(
    (first, second) =>
      SCOPE_SORT_ORDER[first.scope] - SCOPE_SORT_ORDER[second.scope] ||
      Number(first.isGeneratedOrLockFile) - Number(second.isGeneratedOrLockFile) ||
      compareFileNames(first.filePath, second.filePath)
  )
  return queue
}

export function filterMobileDiffReviewQueue(
  queue: readonly MobileDiffReviewQueueItem[],
  filter: MobileDiffReviewQueueFilter
): MobileDiffReviewQueueItem[] {
  return filter === 'all' ? [...queue] : queue.filter((item) => item.scope === filter)
}
