import type { WebContents } from 'electron'
import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { PageEmulation, mediaFeatures } from '../commands/browser-page-emulation'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { sendGuestCdpCommand } from './guest-cdp-command'

const pages = new WeakMap<WebContents, PageEmulation>()

export function guestSiteMediaFeatures(guest: WebContents, scheme?: string) {
  const media = pages.get(guest)?.media
  return media
    ? mediaFeatures(media, scheme)
    : [{ name: 'prefers-color-scheme', value: scheme ?? '' }]
}

export async function resetGuestMedia(guest: WebContents): Promise<void> {
  const page = pages.get(guest)
  if (page?.media) {
    await page.set({ kind: 'media', forcedColors: 'reset' })
  }
}

export function setGuestPageEmulation(guest: WebContents, override: BrowserPageEmulation) {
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
  return page.set(override)
}
