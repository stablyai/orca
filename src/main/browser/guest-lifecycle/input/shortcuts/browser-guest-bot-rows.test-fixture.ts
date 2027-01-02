import type { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { onTestFinished } from 'vitest'
import { setBotRowsShortcutAvailable } from './browser-guest-bot-rows-shortcut'
import { setupGuestShortcutForwarding } from './browser-guest-shortcut-forwarding'

export function botRowsGuest(
  createFakeGuest: () => { guest: WebContents; emitter: EventEmitter },
  bindings: string[]
) {
  const { guest, emitter } = createFakeGuest()
  let channel: string | undefined
  const renderer = Object.assign(createFakeGuest().guest, {
    mainFrame: {},
    send: (name: string) => {
      channel = name
    }
  })
  onTestFinished(
    setupGuestShortcutForwarding({
      guest,
      browserTabId: 'page',
      resolveRenderer: () => renderer,
      getKeybindings: () => ({ 'sidebar.bots.toggleAllRows': bindings })
    })
  )
  return {
    guest,
    available: (value: boolean) => setBotRowsShortcutAvailable(renderer.mainFrame, value),
    blur: () => emitter.emit('blur'),
    press(input: Partial<Electron.Input> & { altGraph?: boolean } = {}) {
      channel = undefined
      const event = new Event('before-input-event', { cancelable: true })
      emitter.emit('before-input-event', event, {
        type: 'keyDown',
        key: 'F8',
        code: 'F8',
        control: true,
        ...input
      })
      return event.defaultPrevented ? (channel ?? 'suppressed') : 'page'
    }
  }
}
