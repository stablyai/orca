import { useLayoutEffect, useState, type RefObject } from 'react'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'
import type { BotsRevealRequest } from './bots-sidebar-reveal-context'
import { watchPendingSidebarRename } from '@/components/sidebar/worktree-list/navigation/watch-pending-sidebar-rename'
import { findBotsRevealElement } from './bots-sidebar-reveal-dom'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import { unfoldBotFolder } from './bot-folder-storage'
import { useAppStore } from '@/store'
import * as group from '../../../../shared/sidebar-list/sections/group-keys'
import { appStoreActions } from '@/store/actions'
// The live reveal still scrolls, but its completion must no longer start an editor.
function cancelWorkerRename(request: BotsRevealRequest | null): void {
  if (request?.beginRename) {
    request.beginRename = false
  }
}

export function useBotSidebarRename(
  listRef: RefObject<HTMLDivElement | null>,
  listShown: boolean,
  savedEntries: readonly BotSidebarSelectionEntry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  arranged: readonly BotSidebarSelectionEntry[],
  visible: readonly BotSidebarSelectionEntry[],
  foldersEnabled: boolean,
  endForReveal: () => void,
  focusId: string | undefined,
  cancelRename: boolean,
  options?: { readonly foldGroupKey?: string; readonly revealKind?: 'all' | 'bot' | 'group' }
) {
  const foldGroupKey = options?.foldGroupKey ?? group.BOTS_GROUP_KEY
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  const reveal = useBotsSidebarReveal(
    listRef,
    listShown,
    savedEntries,
    homeWorkers,
    () => {
      endForReveal()
      setPendingRenameKey(null)
    },
    { foldGroupKey, revealKind: options?.revealKind }
  )
  const revealId = pendingRenameKey ?? focusId ?? reveal.request?.target.entryKey
  useLayoutEffect(() => {
    if (revealId && foldersEnabled) {
      let current = true
      unfoldBotFolder(revealId, () => current)
      return () => {
        current = false
      }
    }
    return undefined
  }, [revealId, foldersEnabled])
  const handleRenameEntry = (entryKey: string) => {
    cancelWorkerRename(reveal.request)
    endForReveal()
    setPendingRenameKey(entryKey)
    if (useAppStore.getState().collapsedGroups.has(foldGroupKey)) {
      appStoreActions.toggleCollapsedGroup(foldGroupKey)
    }
  }
  if (pendingRenameKey && (cancelRename || !arranged.some((e) => e.id === pendingRenameKey))) {
    setPendingRenameKey(null)
  }
  const listedRename = pendingRenameKey && visible.some((e) => e.id === pendingRenameKey)
  useLayoutEffect(() => {
    const list = listRef.current
    const worker = reveal.request
    if (worker?.beginRename && list) {
      if (cancelRename) {
        return cancelWorkerRename(worker)
      }
      const getWorker = () => findBotsRevealElement(list, worker.target, 3)
      return watchPendingSidebarRename(getWorker, () => cancelWorkerRename(worker))
    }
    if (!pendingRenameKey || !list) {
      return
    }
    if (listedRename) {
      botSidebarVirtualScrollers.get(list)?.(pendingRenameKey)
    }
    const getRow = () => findBotsRevealElement(list, { entryKey: pendingRenameKey }, 1)
    return watchPendingSidebarRename(getRow, () => setPendingRenameKey(null))
  }, [pendingRenameKey, listedRename, reveal.request, cancelRename, listRef])
  const renameProps = (id: string) =>
    pendingRenameKey === id
      ? {
          beginRename: true,
          onBeginRenameConsumed: () => setPendingRenameKey((c) => (c === id ? null : c))
        }
      : {}
  return { reveal, revealId, handleRenameEntry, renameProps }
}
