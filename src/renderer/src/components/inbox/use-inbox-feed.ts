// What the Inbox shows, and its tab's count of what waits. The panel reads every entry; the tab only the
// counts the host publishes, so a closed Inbox loads no list.
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { OwnerInboxEntry } from '../../../../shared/owner-inbox/owner-inbox-entry'
import { getWorktreePathBasenameFromId } from '../../../../shared/worktree/id'
import {
  INBOX_PLACE_KEYS,
  selectInboxWorkspaceLabel,
  type InboxPlaceState
} from './inbox-source-label'
import { useInboxEntries } from './inbox-entry-store'
import { useInboxOpenCounts } from './inbox-open-counts-store'

/** An entry as the Inbox lists it. */
export type InboxFeedItem = {
  key: string
  entry: OwnerInboxEntry
  /** The workspace the entry came from, as its card names its source. */
  label: string
  /** The time the Inbox orders it by. */
  sortAt: number
}

export type InboxFeed = {
  loaded: boolean
  /** Reading the inbox failed, so what waits is unknown. */
  failed: boolean
  /** What waits, newest first. */
  items: readonly InboxFeedItem[]
}

const placeFields = (fields: InboxPlaceState): InboxPlaceState => fields

export function useInboxFeed(): InboxFeed {
  const t = useTranslate()
  const inbox = useInboxEntries()
  const state = useAppStoreFields(INBOX_PLACE_KEYS, placeFields)
  const noWorkspace = t('inbox.noWorkspace', 'No workspace')
  const items = inbox.entries.map((entry) => ({
    key: entry.id,
    entry,
    sortAt: entry.createdAt,
    label: entry.worktreeId
      ? (selectInboxWorkspaceLabel(state, entry.worktreeId) ??
        getWorktreePathBasenameFromId(entry.worktreeId) ??
        noWorkspace)
      : noWorkspace
  }))
  return {
    loaded: inbox.loaded,
    failed: inbox.failed,
    items: items.sort((a, b) => b.sortAt - a.sortAt)
  }
}

/** What the Inbox's tab counts as waiting: the host's published count of open entries. */
export function useInboxWaitingCount(): number {
  return useInboxOpenCounts().groups.reduce((sum, { count }) => sum + count, 0)
}
