import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { toast } from 'sonner'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderRow } from './bot-sidebar-folders'
import { FolderFilterBar } from './FolderFilterBar'
import { openBotSession } from './bot-session-open'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'
import { collapseAllFoldWrites, restoreFoldSnapshot, unfoldFoldIds } from './folder-filter-folds'
import {
  NO_FILTER,
  createRowsReader,
  foldSnapshot,
  hitFolderIds,
  isFiltering,
  rowMembers,
  type FolderFilterState,
  type FolderKeyIndex,
  type FolderListRow
} from './folder-filter-state'

type DoneHit = { bot: Bot; paneKey: string; at: number }

/** A folder's done sessions that still carry an unread marker, newest end first; ties keep a
 *  stable pane-key order so repeated clicks walk the same sequence. */
function doneHits(state: ReturnType<AppStateView['getState']>, members: readonly Entry[]) {
  const statuses = state.agentStatusByPaneKey
  const unread = state.unreadAgentCompletionPanes
  const seen = new Set<string>()
  const hits: DoneHit[] = []
  for (const member of members) {
    if (member.kind !== 'bot' || member.bot.paused) {
      continue
    }
    const worktreeId = folderWorkspaceKey(member.home.id)
    for (const row of statuses.projection.entries(worktreeId, statuses)) {
      if (row.state !== 'done' || !unread[row.paneKey] || seen.has(row.paneKey)) {
        continue
      }
      if (!chatPaneKeySessionId(row.paneKey)) {
        continue
      }
      seen.add(row.paneKey)
      hits.push({
        bot: member.bot,
        paneKey: row.paneKey,
        at: row.turnEndedAt ?? row.updatedAt ?? 0
      })
    }
  }
  return hits.sort((a, b) => b.at - a.at || a.paneKey.localeCompare(b.paneKey))
}

/** The list's view filter: G (global, any dot badge), F(x) (a folder, its spinner badge), both at
 *  once, the fold snapshot S0 taken on entering and restored on returning to N, and the
 *  "collapse all folders" action with its S0 <- COL rewrite while filtering. */
export function useFolderFilter(rows: readonly FolderListRow[], grouped?: FolderKeyIndex) {
  const view = useAppStateView()
  const t = useTranslate()
  const [filter, setFilter] = useState<FolderFilterState>(NO_FILTER)
  const current = useRef<FolderFilterState>(NO_FILTER)
  const doneCursor = useRef(new Map<string, string>())

  const commit = useCallback((next: FolderFilterState): void => {
    current.current = next
    setFilter(next)
  }, [])

  /** Every folder's folded state as the rows draw them now (secondary windows read their own
   *  `collapsedGroups` through the rows, so this is S0 for whichever window it is). */
  const snapshotNow = useCallback((): Map<string, boolean> => foldSnapshot(rows), [rows])

  /** Back to N: restores S0; S0 stays on the state until `restore` reports success (WR-4), unless
   *  the list is filtering again or holds a newer S0, so a failed save leaves a retryable snapshot. */
  const restore = useCallback(
    (snap: ReadonlyMap<string, boolean> | null): void => {
      if (!snap) {
        return
      }
      restoreFoldSnapshot(
        snap,
        () => isFiltering(current.current),
        () => {
          const state = current.current
          if (!isFiltering(state) && state.snap === snap) {
            commit({ ...state, snap: null })
          }
        }
      )
    },
    [commit]
  )

  const unfold = useCallback((ids: ReadonlySet<string>, stillActive: () => boolean): void => {
    unfoldFoldIds(ids, () => isFiltering(current.current) && stillActive())
  }, [])

  /** Leaves one source; when that was the last, returns to N and restores S0. S0 is kept on the
   *  state until `restore` succeeds (WR-4) so the `isFiltering` guard inside it is live and a
   *  failed save leaves a retryable snapshot. */
  const drop = useCallback(
    (next: { global: boolean; folders: ReadonlySet<string> }): void => {
      const state = current.current
      const leaving = { ...state, ...next }
      commit(leaving)
      if (!isFiltering(leaving)) {
        restore(state.snap)
      }
    },
    [commit, restore]
  )

  const toggleGlobal = useCallback((): void => {
    const state = current.current
    if (state.global) {
      drop({ global: false, folders: state.folders })
      return
    }
    const snap = isFiltering(state) ? state.snap : snapshotNow()
    commit({ global: true, folders: state.folders, snap })
    unfold(hitFolderIds(view, rows), () => current.current.global)
  }, [commit, drop, snapshotNow, unfold, view, rows])

  const toggleFolder = useCallback(
    (folderId: string): void => {
      const state = current.current
      const folders = new Set(state.folders)
      if (folders.delete(folderId)) {
        drop({ global: state.global, folders })
        return
      }
      const snap = isFiltering(state) ? state.snap : snapshotNow()
      folders.add(folderId)
      commit({ global: state.global, folders, snap })
      unfold(
        new Set([folderId]),
        () => current.current.folders.has(folderId) || current.current.global
      )
    },
    [commit, drop, snapshotNow, unfold]
  )

  const clearGlobal = useCallback((): void => {
    const state = current.current
    if (state.global) {
      drop({ global: false, folders: state.folders })
    }
  }, [drop])

  const clearFolder = useCallback(
    (folderId: string): void => {
      const state = current.current
      const folders = new Set(state.folders)
      if (folders.delete(folderId)) {
        drop({ global: state.global, folders })
      }
    },
    [drop]
  )

  const clearAll = useCallback((): void => {
    const state = current.current
    if (isFiltering(state)) {
      drop({ global: false, folders: new Set<string>() })
    }
  }, [drop])

  /** Folds every folder and every bot's chats. While filtering, S0 becomes COL at once (R11=B). */
  const collapseAll = useCallback((): void => {
    const state = current.current
    if (isFiltering(state)) {
      const col = new Map<string, boolean>()
      for (const row of rows) {
        if (row.kind === 'folder') {
          col.set(row.folder.id, true)
        }
      }
      commit({ ...state, snap: col })
    }
    collapseAllFoldWrites(rows)
  }, [commit, rows])

  const jumpDone = useCallback(
    (row: FolderRow<Entry>): void => {
      const hits = doneHits(view.getState(), rowMembers(row))
      if (hits.length === 0) {
        return
      }
      const previous = doneCursor.current.get(row.id)
      const found = previous ? hits.findIndex((hit) => hit.paneKey === previous) : -1
      const index = found === -1 ? 0 : (found + 1) % hits.length
      const next = hits[index]!
      doneCursor.current.set(row.id, next.paneKey)
      const sessionId = chatPaneKeySessionId(next.paneKey)
      if (sessionId) {
        openBotSession(next.bot, sessionId)
      }
      if (found !== -1 && index === 0) {
        toast.info(t('bots.folders.last', 'Last decision in this folder'))
      }
    },
    [view, t]
  )

  const filtering = isFiltering(filter)
  // A failed restore keeps S0 on the state; retry whenever the window's folds change under it.
  const ownFolds = useAppStore((state) => (isSecondaryAppWindow() ? state.collapsedGroups : null))
  useEffect(() => {
    const state = current.current
    if (!isFiltering(state) && state.snap) {
      restore(state.snap)
    }
  }, [ownFolds, restore])
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!filtering) {
        return () => {}
      }
      const statuses = view.getState().agentStatusByPaneKey
      const homeKeys = new Set<string>()
      for (const row of rows) {
        for (const member of rowMembers(row)) {
          if (member.kind === 'bot' && !member.bot.paused) {
            homeKeys.add(folderWorkspaceKey(member.home.id))
          }
        }
      }
      const stops = Array.from(homeKeys, (homeKey) =>
        statuses.projection.subscribe(`keys\0${homeKey}`, listener)
      )
      stops.push(statuses.subscribeChanges(listener))
      stops.push(subscribeAppStoreKeys(['unreadAgentCompletionPanes'], listener))
      return () => stops.forEach((stop) => stop())
    },
    [view, rows, filtering]
  )
  const read = useMemo(
    () => createRowsReader(view, rows, filter, grouped),
    [view, rows, filter, grouped]
  )
  const visibleRows = useAppViewExternalStore(subscribe, read)

  const folderProps = useCallback(
    (row: FolderRow<Entry>) => ({
      globalPressed: filter.global,
      folderPressed: filter.folders.has(row.folder.id),
      onToggleGlobal: toggleGlobal,
      onToggleFolder: () => toggleFolder(row.folder.id),
      onJumpDone: () => jumpDone(row)
    }),
    [filter.global, filter.folders, toggleGlobal, toggleFolder, jumpDone]
  )

  const folderNames = Array.from(filter.folders, (id) => {
    const row = rows.find((candidate) => candidate.kind === 'folder' && candidate.folder.id === id)
    return { id, name: row && row.kind === 'folder' ? row.folder.name : id }
  })
  const filterBar: ReactNode = filtering
    ? createElement(FolderFilterBar, {
        global: filter.global,
        folders: folderNames,
        empty: visibleRows.length === 0,
        onClearGlobal: clearGlobal,
        onClearFolder: clearFolder,
        onClearAll: clearAll
      })
    : null
  return {
    visibleRows,
    /** The bot rows on screen: what keyboard cycling and drag follow. */
    visibleBots: visibleRows.filter((row) => row.kind !== 'folder'),
    folderProps,
    filterBar,
    canCollapseAllFolders: visibleRows.some((row) => row.kind === 'folder' && !row.folder.folded),
    collapseAllFolders: collapseAll
  }
}
