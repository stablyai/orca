import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { toast } from 'sonner'
import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { subscribeBotFolders } from './folders/bot-folder-preference'
import { botNeedsYouCount } from './bot-needs-you-read'
import type { BotAskPermissions } from './folders/bot-folder-attention'
import { subscribeFilterSources } from './folder-filter-sources'
import { doneHits } from './folder-filter-done'
import { dismissStaleAgentRowByKey } from '@/lib/agent-status/presentation/stale-agent-row'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { activateWorktreeAgentPane } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-activation'
import type { FolderRow } from './folders/bot-sidebar-folders'
import { FolderFilterBar } from './FolderFilterBar'
import { openBotSession } from './chats/bot-session-open'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import {
  collapseAllFoldWrites,
  expandAllFoldWrites,
  restoreFoldSnapshot,
  unfoldFoldIds
} from './folder-filter-folds'
import {
  NO_FILTER,
  colSnapshot,
  createRowsReader,
  foldSnapshot,
  hitFolderIds,
  isFiltering,
  leaveSources,
  needsYouProbe,
  rowMembers,
  widenPending,
  type FoldSnap,
  type FolderFilterState,
  type FolderKeyIndex,
  type FolderListRow
} from './folder-filter-state'

const EMPTY_PERMISSIONS: BotAskPermissions = new Map()

/** Bumped for each shared-layout change while a failed restore waits for its retry, so the hook
 *  re-renders only then and not on every fold change (WC-A). */
let layoutChangeCount = 0
const readLayoutChangeCount = (): number => layoutChangeCount

/** The list's view filter: G (global, any dot badge), F(x) (a folder, its spinner badge), both at
 *  once, the fold snapshot S0 taken on entering and restored on returning to N, and the
 *  "collapse all folders" action with its S0 <- COL rewrite while filtering. */
export function useFolderFilter(
  rows: readonly FolderListRow[],
  grouped?: FolderKeyIndex,
  permissions: BotAskPermissions = EMPTY_PERMISSIONS,
  foldersEnabled = true,
  pinnedOwn?: ReadonlySet<string>
) {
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

  /** Runs the restore write on `state.pending`, settling it once it lands; a failed main-window
   *  save keeps `pending` on the state (WR-4) so the effect below retries. `isStale` guards a
   *  write the state has moved past. */
  const runWrite = useCallback(
    (write: FolderFilterState['pending'], isStale: () => boolean): void => {
      if (!write) {
        return
      }
      restoreFoldSnapshot(write, isStale, () => {
        const state = current.current
        if (state.pending === write) {
          commit({ ...state, pending: null })
        }
      })
    },
    [commit]
  )

  const unfold = useCallback((ids: ReadonlySet<string>, stillActive: () => boolean): void => {
    unfoldFoldIds(ids, () => isFiltering(current.current) && stillActive())
  }, [])

  /** Leaves one or more sources: each left source restores its own snapshot, then the sources
   *  still active replay their entry unfolds (S-FOLD-2); the last source returns to N on S0_N. */
  const drop = useCallback(
    (next: { global: boolean; folders: ReadonlySet<string> }): void => {
      const state = current.current
      const gReplayIds = next.global ? hitFolderIds(view, rows) : new Set<string>()
      const left = leaveSources(state, next, gReplayIds)
      current.current = left.state
      setFilter(left.state)
      runWrite(left.write, () => {
        const now = current.current
        return now.pending !== left.state.pending && isFiltering(now)
      })
    },
    [runWrite, view, rows]
  )

  const toggleGlobal = useCallback((): void => {
    const state = current.current
    if (state.global) {
      drop({ global: false, folders: state.folders })
      return
    }
    const now = snapshotNow()
    const snapN = state.snapN ?? now
    const hits = hitFolderIds(view, rows)
    // Entering a source ends R18's no-replay: 全部收起 keeps one-source exits folded only until the
    // next source is entered. In N the entry also drops a failed S0_N restore still pending (the
    // entry's unfold supersedes it, so the retry effect cannot fold the folders just opened back);
    // inside a filter the pending source restore is kept, its replay widened to the folders this
    // entry opens, so the retry does not fold them back either (WC-1).
    const pending = isFiltering(state) ? widenPending(state.pending, hits) : null
    commit({ ...state, global: true, snapN, snapG: now, col: false, pending })
    unfold(hits, () => current.current.global)
  }, [commit, drop, snapshotNow, unfold, view, rows])

  const toggleFolder = useCallback(
    (folderId: string): void => {
      const state = current.current
      const folders = new Set(state.folders)
      if (folders.delete(folderId)) {
        drop({ global: state.global, folders })
        return
      }
      const now = snapshotNow()
      const snapN = state.snapN ?? now
      const snapF = new Map(state.snapF ?? new Map<string, FoldSnap>())
      if (!snapF.has(folderId)) {
        snapF.set(folderId, now)
      }
      folders.add(folderId)
      // Entering a source ends R18's no-replay: 全部收起 keeps one-source exits folded only until
      // the next source is entered. In N the entry also drops a failed S0_N restore still pending
      // (its unfold supersedes it); inside a filter the pending restore is kept with its replay
      // widened to this folder, so the retry cannot fold it back (WC-1).
      const pending = isFiltering(state) ? widenPending(state.pending, new Set([folderId])) : null
      commit({ ...state, global: state.global, folders, snapN, snapF, col: false, pending })
      unfold(new Set([folderId]), () => current.current.folders.has(folderId))
    },
    [commit, drop, snapshotNow, unfold]
  )

  const clearAll = useCallback((): void => {
    const state = current.current
    if (isFiltering(state)) {
      drop({ global: false, folders: new Set<string>() })
    }
  }, [drop])

  /** Clears every filter source for a rename started on a hidden row (CR7-1). The S0_N restore
   *  and opening the target's folder land in ONE write (`replay` holds the target id): the caller's
   *  `unfoldBotFolder` runs in the same frame while the lock has not granted the restore yet, so a
   *  queued restore-then-unfold pair would fold the folder back once the restore lands (WB-1).
   *  This is the single deliberate exception to S-FOLD-5's plain "back to N restores S0_N": the
   *  target's folder stays open for the rename input. */
  const clearFilterForRename = useCallback(
    (entryKey: string): void => {
      const state = current.current
      if (!isFiltering(state)) {
        return
      }
      const targetFolderId = grouped?.byKey.get(entryKey)?.id
      const left = leaveSources(state, { global: false, folders: new Set<string>() }, new Set<string>())
      const write = targetFolderId
        ? (widenPending(left.write, new Set([targetFolderId])) ?? null)
        : left.write
      const next = { ...left.state, pending: write }
      current.current = next
      setFilter(next)
      runWrite(write, () => current.current.pending !== next.pending)
    },
    [grouped, runWrite]
  )

  /** Folds every folder and every bot's chats. While filtering, 全部收起 rewrites S0_N and every
   *  active source's snapshot to COL at once (R17) and later one-source exits replay nothing (R18).
   *  In N it also drops any failed S0_N restore still pending: the collapse supersedes it, so the
   *  retry effect cannot write the stale snapshot back and re-open the folders just collapsed. */
  const collapseAll = useCallback((): void => {
    const state = current.current
    if (isFiltering(state)) {
      const snapFNow = state.snapF ?? new Map<string, FoldSnap>()
      const col = colSnapshot([state.snapN, state.snapG, ...snapFNow.values(), snapshotNow()])
      const snapF = new Map<string, FoldSnap>()
      for (const id of state.folders) {
        snapF.set(id, col)
      }
      commit({ ...state, snapN: col, snapG: state.global ? col : null, snapF, col: true, pending: null })
    } else if (state.pending) {
      commit({ ...state, pending: null })
    }
    collapseAllFoldWrites(rows)
  }, [commit, snapshotNow, rows])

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
      const sessionId = chatPaneKeySessionId(next.paneKey)
      if (sessionId) {
        doneCursor.current.set(row.id, next.paneKey)
        openBotSession(next.bot, sessionId)
      } else {
        // A terminal pane opens its own tab/leaf the way a workspace card's slot does.
        const parsed = parsePaneKey(next.paneKey)
        if (parsed) {
          doneCursor.current.set(row.id, next.paneKey)
          activateWorktreeAgentPane(
            folderWorkspaceKey(next.bot.folderWorkspaceId),
            parsed.tabId,
            next.paneKey,
            next.bot.hostId
          )
        } else {
          // A legacy pane key cannot resolve: tell the user and retire the stale row instead of
          // silently advancing the cursor past a target nothing can open (WR-1).
          dismissStaleAgentRowByKey(next.paneKey)
        }
      }
      if (found !== -1 && index === 0) {
        toast.info(t('bots.folders.last', 'Last decision in this folder'))
      }
    },
    [view, t]
  )

  const filtering = isFiltering(filter)
  // A failed restore keeps its write on the state; retry whenever the window's folds change under it.
  // A secondary window watches its own `collapsedGroups`; the main window watches the shared layout —
  // only counting changes while a restore is pending (WC-A: no whole-layout re-render per fold).
  const ownFolds = useAppStore((state) => (isSecondaryAppWindow() ? state.collapsedGroups : null))
  const subscribeLayoutChanges = useCallback(
    (onChange: () => void) =>
      foldersEnabled
        ? subscribeBotFolders(() => {
            if (!current.current.pending) {
              return
            }
            layoutChangeCount += 1
            onChange()
          })
        : () => {},
    [foldersEnabled]
  )
  const layoutChange = useSyncExternalStore(
    subscribeLayoutChanges,
    readLayoutChangeCount,
    readLayoutChangeCount
  )
  useEffect(() => {
    const state = current.current
    if (state.pending) {
      runWrite(state.pending, () => current.current.pending !== state.pending)
    }
  }, [ownFolds, layoutChange, runWrite])
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!filtering) {
        return () => {}
      }
      return subscribeFilterSources(view, rows, listener)
    },
    [view, rows, filtering]
  )
  const read = useMemo(
    () =>
      createRowsReader(view, rows, filter, grouped, needsYouProbe(permissions, botNeedsYouCount, pinnedOwn)),
    [view, rows, filter, grouped, permissions, pinnedOwn]
  )
  const visibleRows = useAppViewExternalStore(subscribe, read)
  /** The bot rows on screen: what keyboard cycling and drag follow (one stable array per result). */
  const visibleBots = useMemo(
    () => visibleRows.filter((row) => row.kind !== 'folder'),
    [visibleRows]
  )
  /** Opens every visible folder (folder level only, R22); rewrites no snapshot (R23). An explicit
   *  全部展开 supersedes a failed restore still pending: dropping it stops the retry effect from
   *  writing the old snapshot back and folding the folders the user just opened. */
  const expandAll = useCallback((): void => {
    const state = current.current
    if (state.pending) {
      // In N the explicit open supersedes the failed S0_N restore (drop it); inside a filter the
      // pending source restore stays, its replay widened to the folders opened here (WC-1).
      if (isFiltering(state)) {
        const opened = new Set(
          visibleRows.flatMap((row) => (row.kind === 'folder' ? [row.folder.id] : []))
        )
        commit({ ...state, pending: widenPending(state.pending, opened) })
      } else {
        commit({ ...state, pending: null })
      }
    }
    expandAllFoldWrites(visibleRows)
  }, [commit, visibleRows])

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

  // 12-26: no standing bar while a filter has hits (S-EXIT-6); a pressed badge is the exit
  // (S-EXIT-1 / S-EXIT-3). The empty-state row (S-EXIT-5) is the fallback whenever no visible
  // folder row carries a pressed filter badge — the whole list matched nothing, or (G with only
  // loose working bots left) no badge is on screen at all (S-EXIT-1 invariant).
  // `empty` means the whole list has no visible row (loose rows included). The S-EXIT-5 loose-only
  // exception (12-26 clarification + S-EXIT-7): when only loose rows remain the list is not empty,
  // so the row shows just the 退出筛选 button and never the "no match" note (it would contradict
  // the rows on screen).
  const exitBadgeOnScreen = visibleRows.some(
    (row) => row.kind === 'folder' && (filter.global || filter.folders.has(row.folder.id))
  )
  const filterBar: ReactNode =
    filtering && !exitBadgeOnScreen
      ? createElement(FolderFilterBar, { empty: visibleRows.length === 0, onClearAll: clearAll })
      : null
  return {
    visibleRows,
    visibleBots,
    folderProps,
    filterBar,
    collapseAllFolders: collapseAll,
    expandAllFolders: expandAll,
    /** Leaves every filter source (G / F(x)) for a rename on a hidden row; a no-op in N. */
    clearFilter: clearFilterForRename
  }
}
