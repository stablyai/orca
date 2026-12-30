import type { HTMLAttributes } from 'react'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'

const TYPE = 'application/x-orca-bot-item'

type Destination = {
  bot: BotRef
  accepts: (target?: EventTarget | null) => boolean
  position: (event: DragEvent, marker?: HTMLElement) => HTMLElement | undefined
  insert: (item: BotItem) => void
}

let current: Destination | null = null

/** Only the visible, focused chat registers. A drag can't follow a tab switch. */
export function registerBotItemDestination(destination: Destination): () => void {
  current = destination
  return () => {
    if (current === destination) {
      current = null
    }
  }
}

export function botItemDragProps(bot: Bot, item: BotItem): HTMLAttributes<HTMLButtonElement> {
  if (bot.shareViewer || bot.id !== item.owner.botId || item.people?.length) {
    return {}
  }
  const destination = () =>
    current && isSameBot(current.bot, bot) && current.accepts() ? current : null
  return {
    draggable: true,
    'aria-keyshortcuts': 'Alt+Enter',
    onKeyDown(event) {
      if (
        !event.isTrusted ||
        event.nativeEvent.isComposing ||
        event.defaultPrevented ||
        !keybindingMatchesInput('Alt+Enter', event, getShortcutPlatform())
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        destination()?.insert(item)
      }
    },
    onDragStart(event) {
      const chat = destination()
      if (!chat || !event.isTrusted) {
        event.preventDefault()
        return
      }
      const source = event.currentTarget
      // Only an opaque nonce leaves the window. A MIME type alone never identifies an item.
      const nonce = createNonSecureContextUuid()
      event.dataTransfer.clearData()
      event.dataTransfer.setData(TYPE, nonce)
      event.dataTransfer.effectAllowed = 'copy'
      const controller = new AbortController()
      const options = { capture: true, signal: controller.signal }
      let marker: HTMLElement | undefined
      const clear = () => {
        marker?.remove()
        controller.abort()
      }
      const handle = (e: DragEvent) => {
        const data = e.dataTransfer
        const drop = e.type === 'drop'
        const valid =
          e.isTrusted &&
          data?.types.includes(TYPE) &&
          source.isConnected &&
          chat === current &&
          chat.accepts(e.target)
        if (!valid || !data) {
          marker?.remove()
          if (drop) {
            clear()
          }
          return
        }
        e.preventDefault()
        e.stopPropagation()
        data.dropEffect = 'copy'
        if (drop) {
          clear()
          if (data.getData(TYPE) === nonce) {
            chat.position(e)
            chat.insert(item)
          }
        } else {
          const next = chat.position(e, marker)
          if (!next) {
            marker?.remove()
          }
          marker = next
        }
      }
      window.addEventListener('dragover', handle, options)
      window.addEventListener('drop', handle, options)
      window.addEventListener('dragend', clear, options)
      window.addEventListener('dragstart', clear, options)
      window.addEventListener('blur', clear, { signal: controller.signal })
    }
  }
}
