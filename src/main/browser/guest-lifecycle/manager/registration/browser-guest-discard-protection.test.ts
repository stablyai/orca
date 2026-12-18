import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  attemptBrowserGuestUnload,
  canAttemptBrowserGuestUnload,
  installBrowserGuestUnloadPolicy
} from '../../navigation/browser-guest-unload-policy'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  installBrowserGuestDiscardProtection,
  noteBrowserGuestFormData,
  noteBrowserGuestIdleDiscard,
  readBrowserGuestDiscardProtection,
  refreshBrowserGuestDiscardProtection,
  setBrowserGuestSemanticVisibility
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

  it('preserves child POST latch across unresponsive/responsive, avoids latching clean siblings, bounds retries across did-stop-loading, and handles null-sender detach unload', () => {
    vi.useFakeTimers()
    const { guest, emitter, mainFrame, reply, verifyClean, setPostPageState } = createFakeGuest()
    const changed = vi.fn()
    const dispose = installBrowserGuestDiscardProtection(guest, changed)
    try {
      verifyClean(mainFrame)
      const postFrame = createFakeFrame(5, 20, mainFrame)
      const siblingFrame = createFakeFrame(5, 21, mainFrame)
      postFrame.failNextSend = true
      mainFrame.frames = [postFrame, siblingFrame]
      mainFrame.framesInSubtree = [mainFrame, postFrame, siblingFrame]
      emitter.emit('frame-created', {}, { frame: postFrame })
      verifyClean(siblingFrame)

      // Repeated did-stop-loading must not restart retry budget for a failed send.
      for (let i = 0; i < 5; i += 1) {
        emitter.emit('did-stop-loading')
      }
      expect(postFrame.challenges).toHaveLength(0)

      vi.advanceTimersByTime(300)
      expect(postFrame.challenges).toHaveLength(1)
      reply(postFrame, {
        generation: postFrame.challenges[0]!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      // Sibling replaceState while POST body stays in pageState must NOT falsely latch POST on sibling.
      setPostPageState(true)
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: true,
        frame: siblingFrame
      })
      emitter.emit('did-navigate-in-page', {}, 'https://sibling.example/#h', false, 5, 21)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      // Child POST frame calling replaceState drops pageState body -> latches POST even across unresponsive/responsive.
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: true,
        frame: postFrame
      })
      setPostPageState(false)
      emitter.emit('did-navigate-in-page', {}, 'https://post.example/#after', false, 5, 20)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'post'
      })

      emitter.emit('unresponsive')
      emitter.emit('responsive')
      verifyClean(mainFrame)
      verifyClean(postFrame)
      verifyClean(siblingFrame)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'post'
      })

      // Only a real document commit on postFrame clears its POST latch.
      emitter.emit('did-frame-navigate', {}, 'https://post.example/get', 200, 'OK', false, 5, 20)
      verifyClean(postFrame)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      // Removing a dirty iframe with null senderFrame still triggers detach recheck and lifts stale edits.
      reply(postFrame, {
        generation: postFrame.challenges.at(-1)!,
        dirty: true,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      vi.advanceTimersByTime(20)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'edits'
      })
      changed.mockClear()
      mainFrame.frames = [siblingFrame]
      mainFrame.framesInSubtree = [mainFrame, siblingFrame]
      reply(null, { unloaded: true })
      vi.advanceTimersByTime(60)
      expect(changed).toHaveBeenCalled()
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('preserves child navigating across parent dom-ready, avoids parent POST latch from child POST, re-challenges verified frames after HTTP 204, and caches zero POST scans', () => {
    vi.useFakeTimers()
    const {
      guest,
      emitter,
      mainFrame,
      reply,
      verifyClean,
      setPostPageState,
      setLoading,
      getHistoryReads,
      resetHistoryReads
    } = createFakeGuest()
    const dispose = installBrowserGuestDiscardProtection(guest, () => {})
    try {
      verifyClean(mainFrame)
      const child = createFakeFrame(6, 30, mainFrame)
      mainFrame.frames = [child]
      mainFrame.framesInSubtree = [mainFrame, child]
      emitter.emit('frame-created', {}, { frame: child })
      verifyClean(child)

      // Child starts cross-document POST before parent dom-ready -> parent dom-ready must NOT clear navigating.
      setLoading(true)
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: false,
        frame: child
      })
      emitter.emit('dom-ready')
      verifyClean(mainFrame)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })

      // Child commits POST -> parent fragment jump / replaceState must not permanently latch parent,
      // and a fragment jump (1->1) on a POST document must still latch on a subsequent replaceState (1->0).
      setLoading(false)
      setPostPageState(true)
      emitter.emit('did-frame-navigate', {}, 'https://post.example/res', 200, 'OK', false, 6, 30)
      verifyClean(child)
      noteBrowserGuestFormData(guest, 'form-data')
      emitter.emit('did-start-navigation', {
        isMainFrame: true,
        isSameDocument: true,
        frame: mainFrame
      })
      emitter.emit('did-navigate-in-page', {}, 'https://example.com/#s0', true, 1, 1)

      // Child fragment jump keeps body count 1->1; later child replaceState drops 1->0 and MUST latch POST.
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: true,
        frame: child
      })
      emitter.emit('did-navigate-in-page', {}, 'https://post.example/res#frag', false, 6, 30)
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: true,
        frame: child
      })
      setPostPageState(false)
      emitter.emit('did-navigate-in-page', {}, 'https://post.example/res?after', false, 6, 30)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'protected',
        reason: 'post'
      })

      // Newly discovered frame with no state must report unknown/frames (never protected/post),
      // and a sibling replaceState while parent is navigating must still be challenged on settle.
      setPostPageState(true)
      emitter.emit('did-frame-navigate', {}, 'https://post.example/res2', 200, 'OK', false, 6, 30)
      verifyClean(child)
      const unchallenged = createFakeFrame(6, 31, mainFrame)
      mainFrame.frames = [child, unchallenged]
      mainFrame.framesInSubtree = [mainFrame, child, unchallenged]
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'unknown',
        reason: 'frames'
      })
      emitter.emit('did-start-navigation', {
        isMainFrame: true,
        isSameDocument: false,
        frame: mainFrame
      })
      emitter.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: true,
        frame: unchallenged
      })
      emitter.emit('did-navigate-in-page', {}, 'https://sibling.example/#load', false, 6, 31)
      emitter.emit('dom-ready')
      verifyClean(mainFrame)
      expect(unchallenged.challenges.length).toBeGreaterThan(0)
      reply(unchallenged, {
        generation: unchallenged.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      mainFrame.frames = [child]
      mainFrame.framesInSubtree = [mainFrame, child]

      setPostPageState(false)
      emitter.emit('did-frame-navigate', {}, 'https://post.example/get', 200, 'OK', false, 6, 30)
      verifyClean(child)
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })

      // Cached zero-POST scans pageState once across repeated clean iframe replaceState calls.
      resetHistoryReads()
      for (let i = 0; i < 8; i += 1) {
        emitter.emit('did-start-navigation', {
          isMainFrame: false,
          isSameDocument: true,
          frame: child
        })
        emitter.emit('did-navigate-in-page', {}, `https://post.example/get#${i}`, false, 6, 30)
      }
      expect(getHistoryReads()).toBe(1)

      // Previously verified frame is re-challenged after a cancelled main navigation (HTTP 204).
      emitter.emit('did-start-navigation', {
        isMainFrame: true,
        isSameDocument: false,
        frame: mainFrame
      })
      const priorChallenges = child.challenges.length
      emitter.emit('did-stop-loading')
      expect(child.challenges.length).toBeGreaterThan(priorChallenges)
      reply(mainFrame, {
        generation: mainFrame.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      reply(child, {
        generation: child.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      expect(readBrowserGuestDiscardProtection(guest)).toMatchObject({
        protection: 'discardable',
        reason: 'clean'
      })
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it.each([
    { interruption: 'failed child send', isMainFrame: false },
    { interruption: 'iframe history', isMainFrame: false },
    { interruption: 'stall', isMainFrame: true },
    { interruption: 'cancel before veto', isMainFrame: false },
    { interruption: 'cancel after veto', isMainFrame: false },
    { interruption: 'cancel before veto', isMainFrame: true },
    { interruption: 'cancel after veto', isMainFrame: true }
  ])(
    'requires fresh reports for one hidden retry after $interruption (main frame: $isMainFrame)',
    async ({ interruption, isMainFrame }) => {
      vi.useFakeTimers()
      const { guest, emitter, mainFrame, reportClean, verifyClean } = createFakeGuest()
      const child = createFakeFrame(2, 7, mainFrame)
      mainFrame.framesInSubtree = [mainFrame, child]
      let rearms = 0
      const dispose = installBrowserGuestDiscardProtection(guest, (rearm) => {
        if (rearm) {
          rearms += 1
        }
      })
      const uninstall = installBrowserGuestUnloadPolicy(guest)
      try {
        verifyClean(mainFrame)
        verifyClean(child)
        setBrowserGuestSemanticVisibility(guest, false)
        let stale: string
        if (interruption === 'failed child send') {
          stale = child.challenges.at(-1)!
          child.failNextSend = true
          expect(await refreshBrowserGuestDiscardProtection(guest)).toBe(false)
        } else {
          const closing = Promise.withResolvers<void>()
          guest.close = () => closing.resolve()
          const unload = attemptBrowserGuestUnload(guest, {
            prepare: (signal) => refreshBrowserGuestDiscardProtection(guest, signal)
          })
          reportClean(mainFrame)
          reportClean(child)
          await closing.promise
          const isSameDocument = interruption === 'iframe history'
          const frame = isMainFrame ? mainFrame : child
          if (interruption === 'stall') {
            emitter.emit('unresponsive')
          } else {
            emitter.emit('did-start-navigation', { isMainFrame, isSameDocument, frame })
          }
          if (isSameDocument) {
            emitter.emit('did-navigate-in-page', {}, 'https://example.com/#next', false, 2, 7)
          } else if (interruption === 'cancel before veto') {
            emitter.emit(
              'did-fail-provisional-load',
              {},
              -3,
              'ERR_ABORTED',
              '',
              isMainFrame,
              frame.processId,
              frame.routingId
            )
            reportClean(mainFrame)
            reportClean(child)
          }
          stale = child.challenges.at(-1)!
          await vi.advanceTimersByTimeAsync(interruption === 'stall' ? 550 : 10_000)
          expect(rearms).toBe(0)
          expect(canAttemptBrowserGuestUnload(guest)).toBe(false)
          const late = new Event('-before-unload-fired', { cancelable: true })
          emitter.emit(late.type, late, true)
          expect(late.defaultPrevented).toBe(true)
          expect(await unload).toBe('aborted')
          expect(canAttemptBrowserGuestUnload(guest)).toBe(true)
          if (interruption === 'stall') {
            emitter.emit('responsive')
          } else if (interruption === 'cancel after veto') {
            reportClean(mainFrame)
            reportClean(child)
            vi.advanceTimersByTime(10_000)
            expect(rearms).toBe(0)
            emitter.emit('did-stop-loading')
          }
        }
        reportClean(mainFrame)
        reportClean(child, stale)
        vi.advanceTimersByTime(10_000)
        expect(rearms).toBe(0)
        reportClean(child)
        vi.advanceTimersByTime(10_000)
        expect(rearms).toBe(1)
        child.failNextSend = true
        expect(await refreshBrowserGuestDiscardProtection(guest)).toBe(false)
        reportClean(mainFrame)
        vi.advanceTimersByTime(1_000)
        reportClean(child)
        vi.advanceTimersByTime(10_000)
        expect(rearms).toBe(1)
      } finally {
        uninstall()
        dispose()
        vi.useRealTimers()
      }
    }
  )

  it.each([
    ['main load', 'dispatch'],
    ['stall', 'dispatch'],
    ['main load', 'backoff'],
    ['child load', 'backoff'],
    ['stall', 'backoff']
  ])('requires fresh replies to retry a %s at %s', async (cause, stage) => {
    vi.useFakeTimers()
    const { guest, emitter, mainFrame, reportClean, verifyClean } = createFakeGuest()
    const child = createFakeFrame(2, 7, mainFrame)
    mainFrame.framesInSubtree = [mainFrame, child]
    let rearms = 0
    const dispose = installBrowserGuestDiscardProtection(guest, (rearm) => {
      if (rearm) {
        rearms += 1
      }
    })
    try {
      verifyClean(mainFrame)
      verifyClean(child)
      setBrowserGuestSemanticVisibility(guest, false)
      if (stage === 'backoff') {
        const refresh = refreshBrowserGuestDiscardProtection(guest)
        vi.advanceTimersByTime(600)
        expect(await refresh).toBe(false)
        reportClean(mainFrame)
        reportClean(child)
        vi.advanceTimersByTime(1_000)
      }
      const stale = mainFrame.challenges.at(-1)!
      if (cause === 'stall') {
        emitter.emit('unresponsive')
      } else {
        const isMainFrame = cause === 'main load'
        emitter.emit('did-start-navigation', {
          isMainFrame,
          isSameDocument: false,
          frame: isMainFrame ? mainFrame : child
        })
      }
      if (stage === 'dispatch') {
        noteBrowserGuestIdleDiscard(guest)
      }
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(0)
      emitter.emit(cause === 'stall' ? 'responsive' : 'did-stop-loading')
      reportClean(mainFrame, stale)
      reportClean(child)
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(0)
      reportClean(mainFrame)
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(1)
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('rejects live challenges across an in-page navigation but keeps the hidden episode retry', async () => {
    vi.useFakeTimers()
    const { guest, emitter, mainFrame, reportClean, verifyClean } = createFakeGuest()
    let rearms = 0
    const dispose = installBrowserGuestDiscardProtection(guest, (rearm) => {
      if (rearm) {
        rearms += 1
      }
    })
    const navigate = (): void => {
      emitter.emit('did-start-navigation', {
        isMainFrame: true,
        isSameDocument: true,
        frame: mainFrame
      })
      emitter.emit('did-navigate-in-page', {}, 'https://example.com/#next', true, 1, 1)
    }
    try {
      verifyClean(mainFrame)
      setBrowserGuestSemanticVisibility(guest, false)
      const live = refreshBrowserGuestDiscardProtection(guest)
      const stale = mainFrame.challenges.at(-1)!
      navigate()
      reportClean(mainFrame, stale)
      expect(await live).toBe(false)
      expect(readBrowserGuestDiscardProtection(guest).protection).toBe('unknown')
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(0)
      reportClean(mainFrame)
      expect(rearms).toBe(0)
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(1)

      setBrowserGuestSemanticVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, false)
      const late = refreshBrowserGuestDiscardProtection(guest)
      vi.advanceTimersByTime(600)
      expect(await late).toBe(false)
      navigate()
      reportClean(mainFrame)
      navigate()
      expect(rearms).toBe(1)
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(2)
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it.each([
    { stage: 'dispatch', loading: 'never' },
    { stage: 'admission', loading: 'never' },
    { stage: 'admission', loading: 'before verification' },
    { stage: 'admission', loading: 'during backoff' }
  ])(
    'rearms once after a child verifies at idle $stage (loading: $loading)',
    ({ stage, loading }) => {
      vi.useFakeTimers()
      const { guest, emitter, mainFrame, reportClean, verifyClean, setLoading } = createFakeGuest()
      const child = createFakeFrame(2, 7, mainFrame)
      let rearms = 0
      const dispose = installBrowserGuestDiscardProtection(guest, (rearm) => {
        if (rearm) {
          rearms++
        }
      })
      try {
        verifyClean(mainFrame)
        setBrowserGuestSemanticVisibility(guest, false)
        mainFrame.framesInSubtree = [mainFrame, child]
        emitter.emit('frame-created', {}, { frame: child })
        if (stage === 'dispatch') {
          vi.runAllTimers()
          noteBrowserGuestIdleDiscard(guest)
        } else {
          noteBrowserGuestIdleDiscard(guest, readBrowserGuestDiscardProtection(guest))
        }
        reportClean(child, 'stale')
        vi.runAllTimers()
        expect(rearms).toBe(0)
        setLoading(loading === 'before verification')
        reportClean(child)
        if (loading === 'during backoff') {
          vi.advanceTimersByTime(1_000)
          setLoading(true)
        }
        if (loading !== 'never') {
          vi.runAllTimers()
          expect(rearms).toBe(0)
          setLoading(false)
          emitter.emit('did-stop-loading')
          emitter.emit('did-stop-loading')
        }
        vi.runAllTimers()
        expect(rearms).toBe(1)

        emitter.emit('frame-created', {}, { frame: child })
        vi.runAllTimers()
        noteBrowserGuestIdleDiscard(guest)
        reportClean(child)
        vi.runAllTimers()
        expect(rearms).toBe(1)
      } finally {
        dispose()
        vi.useRealTimers()
      }
    }
  )

  it('lets late verification rearm once per hidden episode without admitting a timed-out challenge', async () => {
    vi.useFakeTimers()
    const { guest, emitter, mainFrame, reportClean, verifyClean } = createFakeGuest()
    let rearms = 0
    const dispose = installBrowserGuestDiscardProtection(guest, (rearm) => {
      if (rearm) {
        rearms += 1
      }
    })
    const late = async (): Promise<void> => {
      const attempt = refreshBrowserGuestDiscardProtection(guest)
      vi.advanceTimersByTime(600)
      expect(await attempt).toBe(false)
      reportClean(mainFrame)
    }
    try {
      verifyClean(mainFrame)
      setBrowserGuestSemanticVisibility(guest, false)
      await late()
      expect(rearms).toBe(0)
      // Audio stopped during backoff. The late reply still belongs to this hidden episode.
      emitter.emit('audio-state-changed')
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(0)
      vi.advanceTimersByTime(60_000)
      expect(rearms).toBe(1)
      await late()
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(1)

      setBrowserGuestSemanticVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, false)
      await late()
      setBrowserGuestSemanticVisibility(guest, true)
      setBrowserGuestSemanticVisibility(guest, false)
      vi.advanceTimersByTime(10_000)
      expect(rearms).toBe(1)
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })

  it('refreshes every live frame before discard and vetoes shadow-DOM PiP or missing replies', async () => {
    vi.useFakeTimers()
    const { guest, emitter, mainFrame, reply, verifyClean } = createFakeGuest()
    const dispose = installBrowserGuestDiscardProtection(guest, () => {})
    try {
      verifyClean(mainFrame)
      const child = createFakeFrame(7, 40, mainFrame)
      mainFrame.frames = [child]
      mainFrame.framesInSubtree = [mainFrame, child]
      emitter.emit('frame-created', {}, { frame: child })
      verifyClean(child)

      // Refresh catches silent shadow-DOM PiP reported on the fresh challenge.
      const pipRefresh = refreshBrowserGuestDiscardProtection(guest)
      reply(mainFrame, {
        generation: mainFrame.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      reply(child, {
        generation: child.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: true,
        contentType: 'text/html'
      })
      expect(await pipRefresh).toBe(false)

      // Once PiP clears, missing child reply still times out and vetoes discard.
      reply(child, {
        generation: child.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      const timeoutRefresh = refreshBrowserGuestDiscardProtection(guest, undefined, 100)
      reply(mainFrame, {
        generation: mainFrame.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      vi.advanceTimersByTime(120)
      expect(await timeoutRefresh).toBe(false)

      // When both frames answer clean on the fresh challenge, refresh admits discard.
      verifyClean(child)
      const cleanRefresh = refreshBrowserGuestDiscardProtection(guest)
      const admission = child.challenges.at(-1)!
      reply(mainFrame, {
        generation: mainFrame.challenges.at(-1)!,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      // The initial reply crosses a background retry but still meets the admission deadline.
      vi.advanceTimersByTime(310)
      reply(child, {
        generation: admission,
        dirty: false,
        pictureInPicture: false,
        contentType: 'text/html'
      })
      vi.advanceTimersByTime(500)
      expect(await cleanRefresh).toBe(true)
    } finally {
      dispose()
      vi.useRealTimers()
    }
  })
})
