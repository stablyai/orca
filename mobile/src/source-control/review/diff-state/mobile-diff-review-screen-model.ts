import type {
  DiffComment,
  MobileDiffReviewState
} from '../../../../../src/shared/file-review/diff-comment-types'
import type {
  MobileGitBranchCompareReply as MobileGitBranchCompareResult,
  MobileGitChangedFile
} from '../../branches/git-compare-reply-schema'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import { splitPathSegments } from '../../../../../src/shared/file-access/cross-platform-path'

import type { MobileDiffLine } from './mobile-diff-lines'
import type { MobileDiffReviewQueueItem } from './mobile-diff-review-queue'
import type { MobileDiffReviewFileDescriptor } from './mobile-diff-review-state'
import type { MobileFileMedia } from '../../../files/media/mobile-file-media'
import type { MobileHighlightedDiffLine } from '../../../files/session-documents/mobile-file-syntax'
import type { MobileReviewTerminalTab } from '../terminal-delivery/review-terminal-reply-schema'
import type { Translate } from '../../../i18n/mobile-i18n'

export type ReviewScreenState =
  | { kind: 'loading' }
  | {
      kind: 'ready'
      status: MobileGitStatusResult
      branchCompare: MobileGitBranchCompareResult | null
      branchError?: string
      /** Set when the screen shows one commit's files instead of the worktree's changes. */
      commit?: MobileDiffReviewCommit
      comments: DiffComment[]
      reviewState: MobileDiffReviewState
    }
  /** `hostUpdate`: the computer's Orca is too old, rather than this phone's. */
  | { kind: 'unavailable'; message: string; hostUpdate?: true }
  | { kind: 'error'; message: string }

export type MobileDiffReviewCommit = {
  commitOid: string
  parentOid: string | null
  entries: MobileGitChangedFile[]
}

export type ReviewDiffLine = MobileHighlightedDiffLine<MobileDiffLine>

export type ReviewDiffState =
  | { kind: 'idle' }
  | { kind: 'loading'; itemKey: string }
  | {
      kind: 'ready'
      itemKey: string
      lines: ReviewDiffLine[]
      truncated: boolean
      unstagedDiffContent?: readonly [original: string, modified: string]
      /** An older read's lines, shown until the file's new read lands. */
      outdated?: true
    }
  | { kind: 'binary'; itemKey: string }
  | { kind: 'image'; itemKey: string; dataUri: string }
  | { kind: 'media'; itemKey: string; media: MobileFileMedia }
  | { kind: 'too-large'; itemKey: string; byteLength?: number }
  | { kind: 'deleted'; itemKey: string }
  | { kind: 'error'; itemKey: string; message: string }

export type ComposerState =
  | { mode: 'create'; lineNumber: number }
  | { mode: 'edit'; comment: DiffComment }

export type SendSheetState =
  | { kind: 'loading' }
  | { kind: 'ready'; terminals: MobileReviewTerminalTab[] }
  | { kind: 'error'; message: string; terminals: MobileReviewTerminalTab[] }

export type GitMutationMethod = 'git.stage' | 'git.unstage' | 'git.discard'

export function firstReviewParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

/** Viewed state and notes track the worktree's changes; a commit's files have neither. */
export function reviewDescriptorFromItem(
  item: MobileDiffReviewQueueItem
): MobileDiffReviewFileDescriptor | null {
  if (item.scope === 'commit') {
    return null
  }
  return {
    key: item.key,
    filePath: item.filePath,
    oldPath: item.oldPath,
    scope: item.scope,
    diffIdentity: item.diffIdentity
  }
}

export function nextReviewIndexAfterMarkReviewed({
  currentIndex,
  currentItemKey,
  filteredQueue
}: {
  currentIndex: number
  currentItemKey: string
  filteredQueue: readonly MobileDiffReviewQueueItem[]
}): number | null {
  const nextIndex = filteredQueue.findIndex(
    (item, index) => index > currentIndex && item.key !== currentItemKey && !item.isReviewed
  )
  const wrappedIndex = filteredQueue.findIndex(
    (item) => item.key !== currentItemKey && !item.isReviewed
  )
  return nextIndex !== -1 ? nextIndex : wrappedIndex !== -1 ? wrappedIndex : null
}

/** The diff's nav subtitle, "docs · Unstaged · 5 of 5": the folder (cut first when long), then the area and position. */
export function mobileDiffReviewPositionLabel(
  {
    item,
    position,
    count
  }: {
    item: MobileDiffReviewQueueItem
    position: number
    count: number
  },
  t: Translate
): { folder: string; detail: string } {
  const folder = splitPathSegments(item.filePath).at(-2) ?? ''
  const area =
    item.area === 'untracked'
      ? t('components.diffReviewFileSummary.untracked', 'Untracked')
      : item.scope === 'commit'
        ? t('sourceControl.commitDetail.title', 'Commit')
        : mobileReviewScopeLabel(item, t)
  const where = t('chat.ask.previewPosition', '{{current}} of {{total}}', {
    current: position,
    total: count
  })
  return { folder, detail: `${area} · ${where}` }
}

/** The jump-to-file sheet's subtitle: what is left in this section. */
export function mobileDiffReviewFilesSubtitle(
  {
    scope,
    count,
    viewedCount
  }: {
    scope: MobileDiffReviewQueueItem['scope'] | null
    count: number
    viewedCount: number
  },
  t: Translate
): string {
  if (scope === 'commit') {
    return count === 1
      ? t('session.diffReviewScreenModel.commitFiles_one', '{{count}} file', { count })
      : t('session.diffReviewScreenModel.commitFiles_other', '{{count}} files', { count })
  }
  if (scope === 'unstaged') {
    return count === 1
      ? t('session.diffReviewScreenModel.uncommittedFiles_one', '{{count}} uncommitted', {
          count
        })
      : t('session.diffReviewScreenModel.uncommittedFiles_other', '{{count}} uncommitted', {
          count
        })
  }
  return t('session.diffReviewScreenModel.viewedOfCount', '{{viewedCount}} of {{count}} viewed', {
    viewedCount,
    count
  })
}

export function mobileReviewScopeLabel(item: MobileDiffReviewQueueItem, t: Translate): string {
  if (item.scope === 'branch') {
    return t('session.diffReviewScreenModel.branch', 'Branch')
  }
  return item.scope === 'staged'
    ? t('session.diffReviewScreenModel.staged', 'Staged')
    : t('session.diffReviewScreenModel.unstaged', 'Unstaged')
}

export function mobileReviewCountLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}
