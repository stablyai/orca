import { useLayoutEffect, useState, type RefObject } from 'react'
import { watchPendingSidebarRename } from '@/components/sidebar/worktree-list/navigation/watch-pending-sidebar-rename'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { useBotsSidebarReveal } from './bots-sidebar-reveal'
import type { BotsRevealRequest } from './bots-sidebar-reveal-context'
import { findBotsRevealElement, type BotsRevealEntry } from './bots-sidebar-reveal-dom'
import { unfoldBotSidebarEntry } from './unfold-bot-sidebar-folders'
import type { BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

// The live reveal still scrolls, but its completion must no longer start an editor.
function cancelWorkerRename(request: BotsRevealRequest | null): void {
  if (request?.beginRename) {
    request.beginRename = false
  }
}

export function useBotSidebarRename({
  listRef,
  listShown,
  savedEntries,
  savedHomeWorkers,
  entries,
  endForReveal,
  windowScoped,
  cancelRename
}: {
  listRef: RefObject<HTMLDivElement | null>
  listShown: boolean
  savedEntries: readonly BotsRevealEntry[]
  savedHomeWorkers: readonly BotHomeWorkersEntry[]
  entries: readonly { id: string }[]
  endForReveal: () => void
  windowScoped: boolean
  cancelRename: boolean
}) {
  const [pendingRenameKey, setPendingRenameKey] = useState<string | null>(null)
  const reveal = useBotsSidebarReveal(
    listRef,
    listShown,
    savedEntries,
    savedHomeWorkers,
    () => {
      endForReveal()
      setPendingRenameKey(null)
    },
    windowScoped
  )
  if (
    pendingRenameKey &&
    (cancelRename || !entries.some((entry) => entry.id === pendingRenameKey))
  ) {
    setPendingRenameKey(null)
  }
  const request = reveal.request
  useLayoutEffect(() => {
    const list = listRef.current
    if (request?.beginRename && list) {
      if (cancelRename) {
        return cancelWorkerRename(request)
      }
      const getWorker = () => findBotsRevealElement(list, request.target, 3)
      return watchPendingSidebarRename(getWorker, () => cancelWorkerRename(request))
    }
    if (!pendingRenameKey || !list) {
      return
    }
    botSidebarVirtualScrollers.get(list)?.(pendingRenameKey)
    const getRow = () => findBotsRevealElement(list, { entryKey: pendingRenameKey }, 1)
    return watchPendingSidebarRename(getRow, () => setPendingRenameKey(null))
  }, [listRef, pendingRenameKey, request, cancelRename])
  const handleRenameEntry = (entryKey: string): void => {
    cancelWorkerRename(request)
    endForReveal()
    setPendingRenameKey(entryKey)
    unfoldBotSidebarEntry(entryKey, undefined, !windowScoped)
  }
  const onRenameConsumed = (id: string): void => {
    setPendingRenameKey((current) => (current === id ? null : current))
  }
  return { reveal, pendingRenameKey, handleRenameEntry, onRenameConsumed }
}
