import type { Translate } from '../../i18n/mobile-i18n'
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Check,
  CloudUpload,
  GitBranch,
  GitPullRequestArrow,
  History,
  RefreshCw,
  type LucideIcon
} from 'lucide-react-native'
import type { MobileSourceControlActionIcon } from '../workflows/mobile-source-control-actions'
import type {
  MobileGitBranchChangeEntry,
  MobileGitBranchCompareReply
} from '../branches/git-compare-reply-schema'
import type {
  MobileGitStatusHostPayload,
  MobileGitStatusEntry
} from '../git/git-status-reply-schema'
import type { ConflictResolution } from '../../../../src/shared/source-control/listing/source-control-entry-actions'
import {
  canOpenMobileGitStatusEntry,
  getMobileConflictResolutions,
  isMobileGitDiscardableEntry,
  isMobileGitStageableEntry,
  isMobileGitUnstageableEntry
} from './mobile-git-status'

export type ScreenState =
  | { kind: 'loading' }
  | { kind: 'ready'; status: MobileGitStatusHostPayload }
  | { kind: 'unavailable'; message: string }
  | { kind: 'error'; message: string }

export type LoadStatusOptions = {
  clearActionErrorOnSuccess?: boolean
  force?: boolean
  rereadSettings?: boolean
}

export type GitRequestError = Error & { code?: string }
export type GitCommitResult = { success: boolean; error?: string; errorCode?: string }

export type MobileGitStatusEntryView = MobileGitStatusEntry & {
  canDiscard: boolean
  canOpen: boolean
  canStage: boolean
  canUnstage: boolean
  conflictResolutions: ConflictResolution[]
  discardActionId: string
  resolveActionId: string
}

// Kept per entry, so a row that did not change is not drawn again.
const entryViews = new WeakMap<MobileGitStatusEntry, MobileGitStatusEntryView>()

// File openers must use the same row canOpen rule as the list.
export function buildMobileGitStatusEntryViews(
  entries: readonly MobileGitStatusEntry[]
): MobileGitStatusEntryView[] {
  return entries.map((entry) => {
    const known = entryViews.get(entry)
    if (known) {
      return known
    }
    const view = {
      ...entry,
      canDiscard: isMobileGitDiscardableEntry(entry),
      canOpen: canOpenMobileGitStatusEntry(entry),
      canStage: isMobileGitStageableEntry(entry),
      canUnstage: isMobileGitUnstageableEntry(entry),
      conflictResolutions: getMobileConflictResolutions(entry),
      discardActionId: `discard:${entry.path}`,
      resolveActionId: `resolve:${entry.path}`
    }
    entryViews.set(entry, view)
    return view
  })
}

export type MobileBranchCompareState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; result: MobileGitBranchCompareReply }
  | { kind: 'error'; message: string }

export type MobileBranchEntryView = MobileGitBranchChangeEntry & {
  canOpen: boolean
}

export const KEYBOARD_COMMIT_BAR_CLEARANCE = 10

export const SOURCE_CONTROL_ACTION_ICONS: Record<MobileSourceControlActionIcon, LucideIcon> = {
  commit: Check,
  push: ArrowUp,
  pull: ArrowDown,
  sync: ArrowDownUp,
  fetch: RefreshCw,
  publish: CloudUpload,
  rebase: GitBranch,
  pr: GitPullRequestArrow,
  branch: GitBranch,
  history: History
}

export const SELECTOR_RETRY_COUNT = 3
export const SELECTOR_RETRY_DELAY_MS = 250

export function formatBranchLabel(
  branch: string | undefined,
  head: string | undefined,
  t: Translate
): string {
  if (branch?.startsWith('refs/heads/')) {
    return branch.slice('refs/heads/'.length)
  }
  return branch || head?.slice(0, 7) || t('sourceControl.screenState.noBranch', 'No branch')
}
