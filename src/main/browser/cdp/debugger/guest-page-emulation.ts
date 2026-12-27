import type { WebContents } from 'electron'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'
import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { PageEmulation, mediaFeatures } from '../commands/browser-page-emulation'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import { acquireElectronDebugger } from './electron-debugger-lease'

const pages = new WeakMap<WebContents, PageEmulation>()

export async function applyGuestSiteMedia(
  guest: WebContents,
  scheme: BrowserSiteColorScheme | undefined,
  released: () => boolean
): Promise<void> {
  if (released() || guest.isDestroyed()) {
    return
  }
  // Navigation needs its scheme before the new document runs, even while a reply is pending.
  const media = pages.get(guest)?.mediaForSite(() => applyGuestSiteMedia(guest, scheme, released))
  const reply = guest.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: mediaFeatures(media, scheme)
  })
  await runDebuggerCommandWithTimeout('Emulation.setEmulatedMedia', () => reply)
}

export function setGuestPageEmulation(guest: WebContents, override: BrowserPageEmulation) {
  // The page command queue owns the turn. A timeout must leave the next turn free to reset.
  return runDebuggerCommandWithTimeout('page emulation', () =>
    readRemoteCliAdmittedPage(guest.id, () => guestPageEmulation(guest).set(override))
  )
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
    page = new PageEmulation((method, params) => dbg.sendCommand(method, params), close)
    guest.once('destroyed', close)
    dbg.once('detach', close)
    pages.set(guest, page)
  }
  return page
}
