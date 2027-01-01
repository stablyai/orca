import { useLayoutEffect, useRef, useState, type RefCallback } from 'react'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import {
  readBotFolderEntryFolded,
  readBotFolders,
  startBotFolderReveal,
  unfoldBotFolder
} from './folders/bot-folder-storage'
import type { BotFolder } from './folders/bot-sidebar-folders'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import { showBotSidebarRow } from './sidebar/reveal-bot-sidebar-row'
import type { useBotSidebarList } from './sidebar/use-bot-sidebar-list'

type RevealList = Pick<ReturnType<typeof useBotSidebarList>, 'arranged' | 'pinned'>

type FocusRequest = {
  entryId: string
  path: readonly BotFolder[]
  onLayout: (folded: boolean | undefined) => void
  onMount: RefCallback<HTMLDivElement>
}

export function useBotTreeAvatarReveal(
  list: RevealList | undefined,
  parents: ReadonlyMap<string, BotFolder> | undefined,
  getList: () => HTMLDivElement | null
) {
  const [request, setRequest] = useState<FocusRequest | null>(null)
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pending.current?.abort(), [])

  const avatarPath = (entryId: string) => {
    const path = parents && botFolderPath(parents, entryId)
    const pinned = list?.pinned
    return pinned?.folded && path?.some(({ id }) => pinned.own.has(botFolderKey(id)))
      ? undefined
      : path
  }
  const path = request && avatarPath(request.entryId)
  const targetFolded =
    request &&
    path?.length === request.path.length &&
    path.every(({ id }, index) => id === request.path[index]?.id) &&
    list?.arranged.some(({ id }) => id === request.entryId)
      ? path.some(({ folded }) => folded)
      : undefined
  useLayoutEffect(() => request?.onLayout(targetFolded))

  const revealEntry = (bot: BotRef, folderId: string): void => {
    const entryId = botSidebarEntryKey(bot)
    const element = getList()
    const original = avatarPath(entryId)
    pending.current?.abort()
    if (!element || !original?.some(({ id }) => id === folderId) || !hasLayoutBox(element)) {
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
    const finish = startBotFolderReveal(entryId, isCurrent)
    const abandon = () => finish(false)
    signal.addEventListener('abort', abandon, { once: true })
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
    let sawUnfolded = !original.some(({ folded }) => folded)
    setRequest({
      entryId,
      path: original,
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
        // Storage can change after unlocking but before the virtual row mounts.
        const live = botFolderPath(indexBotFolders(readBotFolders()).byKey, entryId)
        const moveFocus =
          isCurrent() &&
          original.every(({ id }, index) => live[index]?.id === id) &&
          readBotFolderEntryFolded(entryId, folderId) === false
        if (moveFocus) {
          signal.removeEventListener('abort', abandon)
          finish(true)
        }
        cancel()
        if (moveFocus) {
          const card = row.querySelector<HTMLElement>('[data-worktree-card-surface]')
          showBotSidebarRow(element, card ?? row, true)
        }
      }
    })
    unfoldBotFolder(entryId, isCurrent, { id: folderId, onFailure: cancel })
  }

  const canRevealEntry = (entryId: string, folderId: string) =>
    !list?.pinned || avatarPath(entryId)?.some(({ id }) => id === folderId) === true
  return { focusRequest: targetFolded === false ? request : null, revealEntry, canRevealEntry }
}
