import { useLayoutEffect, useRef, useState, type RefCallback } from 'react'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import { readBotFolderEntryFolded, unfoldBotFolder } from './folders/bot-folder-storage'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import { showBotSidebarRow } from './sidebar/reveal-bot-sidebar-row'
import type { useBotSidebarList } from './sidebar/use-bot-sidebar-list'

type RevealList = Pick<ReturnType<typeof useBotSidebarList>, 'arranged' | 'grouped' | 'pinned'>

type FocusRequest = {
  entryId: string
  folderId: string
  onLayout: (folded: boolean | undefined) => void
  onMount: RefCallback<HTMLDivElement>
}

function folderForAvatar(list: RevealList | undefined, entryId: string) {
  const folder = list?.grouped?.byKey.get(entryId)
  const pinned = list?.pinned
  return folder &&
    !pinned?.own.has(entryId) &&
    !(pinned?.folded && pinned.own.has(`folder:${folder.id}`))
    ? folder
    : undefined
}

export function useBotTreeAvatarReveal(
  list: RevealList | undefined,
  getList: () => HTMLDivElement | null
) {
  const [request, setRequest] = useState<FocusRequest | null>(null)
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pending.current?.abort(), [])

  const folder = request ? folderForAvatar(list, request.entryId) : undefined
  const targetFolder =
    request &&
    folder?.id === request.folderId &&
    list?.arranged.some(({ id }) => id === request.entryId)
      ? folder
      : undefined
  useLayoutEffect(() => request?.onLayout(targetFolder?.folded))

  const revealEntry = (bot: BotRef, folderId: string): void => {
    const entryId = botSidebarEntryKey(bot)
    const element = getList()
    const parent = folderForAvatar(list, entryId)
    pending.current?.abort()
    if (!element || parent?.id !== folderId || !hasLayoutBox(element)) {
      pending.current = null
      setRequest(null)
      return
    }
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const doc = element.ownerDocument
    const origin = doc.activeElement
    const isCurrent = () =>
      !signal.aborted &&
      getList() === element &&
      hasLayoutBox(element) &&
      (doc.activeElement === origin || doc.activeElement === doc.body) &&
      readHostBots(bot.hostId).some(({ id }) => id === bot.id)
    const cancel = (): void => {
      controller.abort()
      if (pending.current === controller) {
        pending.current = null
        setRequest(null)
      }
    }
    const listen = { capture: true, signal }
    doc.addEventListener('pointerdown', cancel, listen)
    doc.addEventListener('focusin', cancel, listen)
    doc.addEventListener(
      'focusout',
      () => {
        queueMicrotask(() => {
          if (origin?.isConnected && doc.activeElement !== origin) {
            cancel()
          }
        })
      },
      listen
    )
    doc.defaultView?.addEventListener('blur', cancel, { signal })
    let sawUnfolded = !parent.folded
    setRequest({
      entryId,
      folderId,
      onLayout: (folded) => {
        if (folded === undefined || (sawUnfolded && folded) || !isCurrent()) {
          cancel()
        } else if (!folded) {
          sawUnfolded = true
        }
      },
      onMount: (row) => {
        if (!row) {
          return
        }
        const moveFocus = isCurrent() && readBotFolderEntryFolded(entryId, folderId) === false
        cancel()
        if (moveFocus) {
          showBotSidebarRow(element, row, true)
        }
      }
    })
    unfoldBotFolder(entryId, isCurrent, { id: folderId, onFailure: cancel })
  }

  return { focusRequest: targetFolder && !targetFolder.folded ? request : null, revealEntry }
}
