import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { WebContents } from 'electron'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'
import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { PageEmulation, mediaFeatures } from '../commands/browser-page-emulation'
import {
  runDebuggerCommandWithTimeout,
  sendDebuggerCommand
} from '../screencast/browser-screencast-debugger-command'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { sendGuestCdpCommand } from './guest-cdp-command'

const pages = new WeakMap<WebContents, PageEmulation>()

// Site display and automation both replace Chromium's entire feature list.
const changes = new WeakMap<WebContents, Promise<void>>()

export function applyGuestSiteMedia(
  guest: WebContents,
  scheme: BrowserSiteColorScheme | undefined,
  released: () => boolean
) {
  return runKeyedSerializedOperation(changes, guest, async () => {
    if (!released() && !guest.isDestroyed()) {
      await sendDebuggerCommand(guest.debugger, 'Emulation.setEmulatedMedia', {
        features: mediaFeatures(pages.get(guest)?.media, scheme)
      })
    }
  })
}

export function setGuestPageEmulation(guest: WebContents, override: BrowserPageEmulation) {
  return runKeyedSerializedOperation(changes, guest, () => guestPageEmulation(guest).set(override))
}

function guestPageEmulation(guest: WebContents): PageEmulation {
  let page = pages.get(guest)
  if (!page) {
    const lease = acquireElectronDebugger(guest)
    const dbg = guest.debugger
    const close = (): void => {
      if (pages.get(guest) !== page) {
        return
      }
      pages.delete(guest)
      guest.off('destroyed', close)
      dbg.off('detach', close)
      lease.release()
    }
    page = new PageEmulation(
      (method, params) =>
        runDebuggerCommandWithTimeout(method, () => sendGuestCdpCommand(guest, method, params)),
      close
    )
    guest.once('destroyed', close)
    dbg.once('detach', close)
    pages.set(guest, page)
  }
  return page
}
