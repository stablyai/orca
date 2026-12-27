import type { WebContents } from 'electron'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'
import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import {
  captureRemoteCliBrowserScope,
  runOutsideRemoteCliBrowserScope
} from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { PageEmulation, mediaFeatures } from '../commands/browser-page-emulation'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import { acquireElectronDebugger } from './electron-debugger-lease'

const pages = new WeakMap<WebContents, PageEmulation>()
const siteSchemes = new WeakMap<WebContents, () => BrowserSiteColorScheme | undefined>()

export async function applyGuestSiteMedia(
  guest: WebContents,
  scheme: BrowserSiteColorScheme | undefined,
  released: () => boolean
): Promise<void> {
  if (released() || guest.isDestroyed()) {
    return
  }
  siteSchemes.set(guest, () => (released() ? undefined : scheme))
  await refreshGuestEmulation(guest, 'media')
}

async function refreshGuestEmulation(
  guest: WebContents,
  kind: BrowserPageEmulation['kind']
): Promise<void> {
  if (guest.isDestroyed() || !guest.debugger.isAttached()) {
    return
  }
  const active = pages.get(guest)?.confirmed(kind)
  // Navigation needs the site scheme before the new document runs, even while a reply is pending.
  if (kind === 'media') {
    const media = active?.kind === 'media' ? active : undefined
    const reply = guest.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: mediaFeatures(media, siteSchemes.get(guest)?.())
    })
    await runDebuggerCommandWithTimeout('Emulation.setEmulatedMedia', () => reply)
    return
  }
  const reply = guest.debugger.sendCommand('Emulation.setTimezoneOverride', {
    timezoneId: active?.kind === 'timezone' ? (active.timezone ?? '') : ''
  })
  await runDebuggerCommandWithTimeout('Emulation.setTimezoneOverride', () => reply)
}

export function setGuestPageEmulation(guest: WebContents, override: BrowserPageEmulation) {
  // The page command queue owns the turn. A timeout must leave the next turn free to reset.
  return runDebuggerCommandWithTimeout('page emulation', () =>
    readRemoteCliAdmittedPage(guest.id, async () => {
      const { hostRevoked } = captureRemoteCliBrowserScope()
      hostRevoked?.throwIfAborted()
      const result = await guestPageEmulation(guest).set(override, hostRevoked)
      hostRevoked?.throwIfAborted()
      return result
    })
  )
}

function guestPageEmulation(guest: WebContents): PageEmulation {
  const existing = pages.get(guest)
  if (existing) {
    return existing
  }
  const lease = acquireElectronDebugger(guest)
  const dbg = guest.debugger
  const page: PageEmulation = new PageEmulation(
    (method, params) => dbg.sendCommand(method, params),
    () => {
      if (pages.get(guest) !== page) {
        return
      }
      pages.delete(guest)
      guest.off('destroyed', page.close)
      dbg.off('detach', page.close)
      lease.release()
    },
    (kind) => runOutsideRemoteCliBrowserScope(() => refreshGuestEmulation(guest, kind))
  )
  guest.once('destroyed', page.close)
  dbg.once('detach', page.close)
  pages.set(guest, page)
  return page
}
