import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { WebContents } from 'electron'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'
import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { PageEmulation, mediaFeatures } from '../commands/browser-page-emulation'
import { runDebuggerCommandWithTimeout } from '../screencast/browser-screencast-debugger-command'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import { acquireElectronDebugger } from './electron-debugger-lease'

const pages = new WeakMap<WebContents, PageEmulation>()
const changes = new WeakMap<WebContents, Promise<void>>()
type PendingMedia = {
  media: Extract<BrowserPageEmulation, { kind: 'media' }>
  restoreSite?: () => Promise<unknown>
}
const pendingMedia = new WeakMap<WebContents, PendingMedia>()

export async function applyGuestSiteMedia(
  guest: WebContents,
  scheme: BrowserSiteColorScheme | undefined,
  released: () => boolean
): Promise<void> {
  if (released() || guest.isDestroyed()) {
    return
  }
  // Navigation needs its scheme before the new document runs, even while a reply is pending.
  const pending = pendingMedia.get(guest)
  if (pending) {
    pending.restoreSite = () => applyGuestSiteMedia(guest, scheme, released)
  }
  const reply = guest.debugger.sendCommand('Emulation.setEmulatedMedia', {
    features: mediaFeatures(pending?.media ?? pages.get(guest)?.media, scheme)
  })
  await runDebuggerCommandWithTimeout('Emulation.setEmulatedMedia', () => reply)
}

export async function setGuestPageEmulation(guest: WebContents, override: BrowserPageEmulation) {
  let expired = false
  const change = runKeyedSerializedOperation(changes, guest, async () => {
    if (expired) {
      return undefined
    }
    return readRemoteCliAdmittedPage(guest.id, () => applyOverride(guest, override))
  })
  // Bound the caller's wait. A dispatched change still owns its place until Chromium answers.
  try {
    return await runDebuggerCommandWithTimeout('page emulation', () => change)
  } finally {
    expired = true
  }
}

async function applyOverride(guest: WebContents, override: BrowserPageEmulation) {
  const page = guestPageEmulation(guest)
  if (override.kind !== 'media') {
    return page.set(override)
  }
  const pending: PendingMedia = { media: override }
  pendingMedia.set(guest, pending)
  try {
    return await page.set(override).finally(() => pendingMedia.delete(guest))
  } catch (error) {
    await pending.restoreSite?.().catch(() => {}) // Keep the original debugger error.
    throw error
  }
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
