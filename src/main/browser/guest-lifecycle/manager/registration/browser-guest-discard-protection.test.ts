import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  installBrowserGuestDiscardProtection,
  readBrowserGuestDiscardProtection
} from './browser-guest-discard-protection'

type FakeFrame = {
  processId: number
  routingId: number
  frames: FakeFrame[]
  framesInSubtree?: FakeFrame[]
  challenges: string[]
  send: (channel: string, payload: unknown) => void
}

function createFakeFrame(processId: number, routingId: number): FakeFrame {
  const frame: FakeFrame = {
    processId,
    routingId,
    frames: [],
    challenges: [],
    send: (channel, payload) => {
      if (channel === BROWSER_GUEST_PROTECTION_CHALLENGE && typeof payload === 'string') {
        frame.challenges.push(payload)
      }
    }
  }
  return frame
}

function createFakeGuest(url = 'https://example.com/page') {
  const emitter = new EventEmitter()
  const mainFrame = createFakeFrame(1, 1)
  mainFrame.framesInSubtree = [mainFrame]
  const guest = Object.assign(emitter, {
    id: 101,
    mainFrame,
    isDestroyed: () => false,
    isCrashed: () => false,
    isCurrentlyAudible: () => false,
    isLoading: () => false,
    getURL: () => url,
    session: {}
  })
  const reply = (
    frame: FakeFrame,
    payload:
      | { ready: true }
      | { generation: string; dirty: boolean; pictureInPicture?: boolean; contentType?: string }
  ): void => {
    emitter.emit(
      'ipc-message',
      { sender: guest, senderFrame: frame },
      BROWSER_GUEST_PROTECTION_REPORT,
      payload
    )
  }
  const verifyClean = (frame: FakeFrame): void => {
    reply(frame, { ready: true })
    const generation = frame.challenges.at(-1)!
    reply(frame, {
      generation,
      dirty: false,
      pictureInPicture: false,
      contentType: 'text/html'
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WebContents test double implementing the events and frame methods exercised by discard protection.
  const webContents = guest as unknown as Electron.WebContents
  return { guest: webContents, emitter, mainFrame, reply, verifyClean }
}

describe('browser guest discard protection across subframes', () => {
  it('allows discarding when main frame and all child frames verify clean, and fails closed for unobserved or navigating subframes', () => {
    const { guest, emitter, mainFrame, reply, verifyClean } = createFakeGuest()
    const dispose = installBrowserGuestDiscardProtection(guest, () => {})
    try {
      verifyClean(mainFrame)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      const iframe = createFakeFrame(2, 7)
      mainFrame.frames = [iframe]
      mainFrame.framesInSubtree = [mainFrame, iframe]
      emitter.emit('frame-created', {}, { frame: iframe })

      // Unobserved child frame fails closed until it answers its challenge.
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })

      // Forged generation from the subframe is ignored.
      reply(iframe, {
        generation: 'forged-token',
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })

      verifyClean(iframe)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      // Starting a subframe navigation blocks discard until the new document verifies clean.
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: false,
        frame: iframe
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })

      emitter.emit('did-frame-navigate', {}, 'https://embed.example/next', 200, 'OK', false, 2, 7)
      verifyClean(iframe)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })
    } finally {
      dispose()
    }
  })

  it('protects dirty, picture-in-picture, and PDF subframes, and clears subframe edits only on commit', () => {
    const { guest, emitter, mainFrame, reply, verifyClean } = createFakeGuest()
    const dispose = installBrowserGuestDiscardProtection(guest, () => {})
    try {
      verifyClean(mainFrame)

      const formFrame = createFakeFrame(3, 11)
      const mediaFrame = createFakeFrame(4, 12)
      mainFrame.frames = [formFrame, mediaFrame]
      mainFrame.framesInSubtree = [mainFrame, formFrame, mediaFrame]
      verifyClean(formFrame)
      verifyClean(mediaFrame)

      const formGen = formFrame.challenges.at(-1)!
      reply(formFrame, {
        generation: formGen,
        dirty: true,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'edits'
      })

      // A clean report on the same document cannot clear recorded subframe edits.
      reply(formFrame, {
        generation: formGen,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'edits'
      })

      // Navigating the subframe to a new document clears its previous edits and re-verifies.
      emitter.emit('did-frame-navigate', {}, 'https://forms.example/done', 200, 'OK', false, 3, 11)
      verifyClean(formFrame)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      const mediaGen = mediaFrame.challenges.at(-1)!
      reply(mediaFrame, {
        generation: mediaGen,
        dirty: false,
        pictureInPicture: true,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'picture-in-picture'
      })

      reply(mediaFrame, {
        generation: mediaGen,
        dirty: false,
        pictureInPicture: false,
        contentType: 'application/pdf'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'pdf'
      })
    } finally {
      dispose()
    }
  })
})
