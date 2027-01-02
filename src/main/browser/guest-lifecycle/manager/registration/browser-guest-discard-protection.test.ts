import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT,
  browserPageAttachFailureReason
} from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  installBrowserGuestDiscardProtection,
  readBrowserGuestDiscardProtection
} from './browser-guest-discard-protection'

type FakeFrame = {
  processId: number
  routingId: number
  top?: FakeFrame
  frames: FakeFrame[]
  framesInSubtree?: FakeFrame[]
  challenges: string[]
  failNextSend?: boolean
  send: (channel: string, payload: unknown) => void
}

function createFakeFrame(processId: number, routingId: number, top?: FakeFrame): FakeFrame {
  const frame: FakeFrame = {
    processId,
    routingId,
    top,
    frames: [],
    challenges: [],
    send: (channel, payload) => {
      if (frame.failNextSend) {
        frame.failNextSend = false
        throw new Error('frame not ready')
      }
      if (channel === BROWSER_GUEST_PROTECTION_CHALLENGE && typeof payload === 'string') {
        frame.challenges.push(payload)
      }
    }
  }
  return frame
}

function makeFormPostPageState(hasPost: boolean): string {
  if (!hasPost) {
    const empty = Buffer.alloc(12)
    empty.writeUInt32LE(8, 0)
    empty.writeInt32LE(30, 4)
    return empty.toString('base64')
  }
  const typeBuf = Buffer.from('text/plain', 'utf16le')
  const buf = Buffer.alloc(8 + 56 + typeBuf.length)
  buf.writeUInt32LE(buf.length - 4, 0)
  buf.writeInt32LE(30, 4)
  const at = 8 + 56
  const body = at - 56
  const text = at - 24
  buf.writeUInt32LE(32, body)
  buf.writeUInt32LE(0, body + 4)
  buf.writeBigUInt64LE(24n, body + 8)
  buf.writeUInt32LE(16, text)
  buf.writeUInt32LE(0, text + 4)
  buf.writeBigUInt64LE(8n, text + 8)
  buf.writeUInt32LE(8 + typeBuf.length, at - 8)
  buf.writeUInt32LE('text/plain'.length, at - 4)
  typeBuf.copy(buf, at)
  return buf.toString('base64')
}

function createFakeGuest(url = 'https://example.com/page') {
  const emitter = new EventEmitter()
  const mainFrame = createFakeFrame(1, 1)
  mainFrame.framesInSubtree = [mainFrame]
  let pageState = makeFormPostPageState(false)
  let loading = false
  let historyReads = 0
  const guest = Object.assign(emitter, {
    id: 101,
    mainFrame,
    isDestroyed: () => false,
    isCrashed: () => false,
    isCurrentlyAudible: () => false,
    isDevToolsOpened: () => false,
    isLoading: () => loading,
    getURL: () => url,
    navigationHistory: {
      getActiveIndex: () => 0,
      getEntryAtIndex: () => {
        historyReads += 1
        return { pageState }
      }
    },
    session: {}
  })
  const reply = (
    frame: FakeFrame | null,
    payload:
      | { ready: true }
      | { unloaded: true }
      | { generation: string; dirty: boolean; pictureInPicture?: boolean; contentType?: string }
  ): void => {
    emitter.emit(
      'ipc-message',
      { sender: guest, senderFrame: frame },
      BROWSER_GUEST_PROTECTION_REPORT,
      payload
    )
  }
  const reportClean = (frame: FakeFrame, generation = frame.challenges.at(-1)!): void => {
    reply(frame, {
      generation,
      dirty: false,
      pictureInPicture: false,
      contentType: 'text/html'
    })
  }
  const verifyClean = (frame: FakeFrame): void => {
    reply(frame, { ready: true })
    reportClean(frame)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal WebContents test double implementing the events and frame methods exercised by discard protection.
  const webContents = guest as unknown as Electron.WebContents
  return {
    guest: webContents,
    emitter,
    mainFrame,
    reply,
    reportClean,
    verifyClean,
    setPostPageState: (hasPost: boolean) => {
      pageState = makeFormPostPageState(hasPost)
    },
    setLoading: (value: boolean) => {
      loading = value
    },
    getHistoryReads: () => historyReads,
    resetHistoryReads: () => {
      historyReads = 0
    }
  }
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

      const iframe = createFakeFrame(2, 7, mainFrame)
      mainFrame.frames = [iframe]
      mainFrame.framesInSubtree = [mainFrame, iframe]
      emitter.emit('frame-created', {}, { frame: iframe })

      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })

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
})

describe('browserPageAttachFailureReason', () => {
  it('classifies partition-unavailable and deleted-profile errors as partition_unavailable', () => {
    expect(
      browserPageAttachFailureReason(
        new Error(
          "Error invoking remote method 'browser:preparePageAttach': Error: browser_page_partition_unavailable"
        )
      )
    ).toBe('partition_unavailable')
    expect(browserPageAttachFailureReason(new Error('browser_page_partition_unavailable'))).toBe(
      'partition_unavailable'
    )
    expect(browserPageAttachFailureReason(new Error('browser_profile_deleted'))).toBe(
      'partition_unavailable'
    )
  })
})
