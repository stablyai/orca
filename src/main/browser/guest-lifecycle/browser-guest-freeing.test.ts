import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { captureFreeableBrowserGuest } from './browser-guest-freeing'
import {
  installBrowserGuestDiscardProtection,
  readBrowserGuestDiscardProtection
} from './manager/registration/browser-guest-discard-protection'

function openPage() {
  const page = { edited: false }
  const emitter = new EventEmitter()
  const report = (payload: unknown): void => {
    emitter.emit(
      'ipc-message',
      { sender: guest, senderFrame: mainFrame },
      BROWSER_GUEST_PROTECTION_REPORT,
      payload
    )
  }
  const mainFrame = {
    processId: 1,
    routingId: 1,
    frames: [],
    framesInSubtree: new Array<unknown>(),
    send: (channel: string, generation: unknown) => {
      if (channel === BROWSER_GUEST_PROTECTION_CHALLENGE) {
        queueMicrotask(() =>
          report({
            generation,
            dirty: page.edited,
            pictureInPicture: false,
            contentType: 'text/html'
          })
        )
      }
    }
  }
  mainFrame.framesInSubtree.push(mainFrame)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal guest whose main frame answers protection challenges.
  const guest = Object.assign(emitter, {
    id: 7,
    mainFrame,
    isDestroyed: () => false,
    isCrashed: () => false,
    isCurrentlyAudible: () => false,
    isDevToolsOpened: () => false,
    isLoading: () => false,
    getURL: () => 'https://example.com/',
    session: {}
  }) as unknown as Electron.WebContents
  const dispose = installBrowserGuestDiscardProtection(guest, () => {})
  report({ ready: true })
  return { page, guest, dispose }
}

it.each([
  { edit: 'never', freeable: true, copies: 1 },
  { edit: 'before the copy', freeable: false, copies: 0 },
  { edit: 'during the copy', freeable: false, copies: 1 }
])('a page edited $edit: freeable $freeable, copies $copies', async (expected) => {
  const { page, guest, dispose } = openPage()
  try {
    await Promise.resolve()
    expect(readBrowserGuestDiscardProtection(guest).protection).toBe('discardable')
    page.edited = expected.edit === 'before the copy'
    let copies = 0
    const freeable = await captureFreeableBrowserGuest(guest, new AbortController().signal, () => {
      copies += 1
      page.edited ||= expected.edit === 'during the copy'
      return true
    })
    expect({ freeable, copies }).toEqual({ freeable: expected.freeable, copies: expected.copies })
  } finally {
    dispose()
  }
})
