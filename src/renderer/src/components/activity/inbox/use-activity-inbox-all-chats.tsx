// Show all chats: the inbox grouped by state under state headings, each group in the inbox's own order.
import React, { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { ActivityStatusGroupHeader } from '../thread-list/activity-thread-controls'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { groupActivityInboxEntries, type ActivityInboxListRow } from './activity-inbox-groups'
import { NO_ACTIVITY_INBOX_RANKS, type ActivityInboxRanks } from './activity-inbox-order'

const NO_KEYS: ReadonlySet<string> = new Set()

export function useActivityInboxAllChats({
  filteredEntries,
  showAllChats,
  setKeptWhileUnreadsOnly,
  setCommittedRanks,
  setOpened
}: {
  filteredEntries: ActivityInboxEntry[]
  showAllChats: boolean
  setKeptWhileUnreadsOnly: (keys: ReadonlySet<string>) => void
  setCommittedRanks: (ranks: ActivityInboxRanks) => void
  setOpened: (entry: ActivityInboxEntry | null) => void
}): {
  /** The entries drawn, in the order drawn. */
  shownEntries: ActivityInboxEntry[]
  /** The same with the state headings between them. */
  listRows: readonly ActivityInboxListRow[]
  setShowAllChats: (on: boolean) => void
} {
  const t = useTranslate()
  const groups = useMemo(
    () => (showAllChats ? groupActivityInboxEntries(filteredEntries, t) : null),
    [showAllChats, filteredEntries, t]
  )
  // Grouping moves rows: keys and range picks follow the order drawn, and skip the headings.
  const shownEntries = useMemo(
    () => (groups ? groups.flatMap((group) => group.entries) : filteredEntries),
    [groups, filteredEntries]
  )
  const listRows = useMemo<readonly ActivityInboxListRow[]>(
    () => (groups ? groups.flatMap((group) => [group, ...group.entries]) : shownEntries),
    [groups, shownEntries]
  )
  const setShowAllChats = useCallback(
    (on: boolean) => {
      // Regroups like Unreads, and drops the kept row: one only this view listed must not outlast it.
      setKeptWhileUnreadsOnly(NO_KEYS)
      setCommittedRanks(NO_ACTIVITY_INBOX_RANKS)
      setOpened(null)
      appStoreActions.setActivityInboxShowAllChats(on)
    },
    [setKeptWhileUnreadsOnly, setCommittedRanks, setOpened]
  )
  return { shownEntries, listRows, setShowAllChats }
}

/** The list draws state headings between entries; every entry keeps the inbox's own key and renderer. */
export function useActivityInboxListRow(
  renderEntry: (entry: ActivityInboxEntry) => React.ReactNode,
  entryKey: (entry: ActivityInboxEntry) => string
): {
  getKey: (row: ActivityInboxListRow) => string
  render: (row: ActivityInboxListRow) => React.ReactNode
} {
  const getKey = useCallback(
    (row: ActivityInboxListRow) => (row.kind === 'group' ? row.key : entryKey(row)),
    [entryKey]
  )
  const render = useCallback(
    (row: ActivityInboxListRow) =>
      row.kind === 'group' ? (
        <div key={row.key} role="presentation" className="pb-1">
          <ActivityStatusGroupHeader
            group={{ label: row.label, state: row.state, threads: row.entries }}
          />
        </div>
      ) : (
        renderEntry(row)
      ),
    [renderEntry]
  )
  return useMemo(() => ({ getKey, render }), [getKey, render])
}
