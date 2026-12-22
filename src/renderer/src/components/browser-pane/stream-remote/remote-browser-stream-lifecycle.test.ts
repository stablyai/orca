import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage,
  encodeBrowserScreencastFrame
} from '../../../../../shared/browser/screencast/browser-screencast-protocol'
import {
  createHarness,
  openStreamAndConfirmReady,
  rpcError,
  settle
} from './remote-browser-stream-lifecycle-test-harness'

describe('RemoteBrowserStreamLifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('applies current ready metadata after open and a viewport restart', async () => {
    const harness = createHarness()
    harness.lifecycle.open()
    await settle()
    const before = harness.appliedTitles.length
    harness.streams[0].emitReady()
    await settle()
    expect(harness.appliedTitles.slice(before)).toEqual(['Example'])
    harness.setViewportSize({ width: 1400, height: 900 })
    harness.lifecycle.restartForViewport('page-1')
    await settle()
    const beforeRestartReady = harness.appliedTitles.length
    harness.streams.at(-1)!.emitReady()
    await settle()
    expect(harness.appliedTitles.slice(beforeRestartReady)).toEqual(['Example'])
  })

  it('keeps a stream live without applying ready metadata superseded by navigation', async () => {
    const harness = createHarness()
    harness.lifecycle.open()
    await settle()
    const before = [...harness.appliedTitles]
    harness.lifecycle.session.invalidateTabInfoReads()
    harness.streams[0].emitReady()
    await settle()
    expect(harness.appliedTitles).toEqual(before)
    expect(harness.currentStatusKind).toBe('live')
  })

  it('drops stale ensureRemotePageWithTab metadata when invalidated before the open tabShow resolves', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })
    const tabShowGate = harness.holdNextTabShow()

    harness.lifecycle.open()
    await settle()

    // Navigation invalidates older tab reads while open()'s browser.tabShow is still on the wire.
    harness.lifecycle.session.invalidateTabInfoReads()
    tabShowGate.release()
    await settle()

    expect(harness.appliedTitles).toEqual([])
    expect(harness.streams).toHaveLength(1)
  })

  it("asks once about the streamed page's dialog and answers it on the host", async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    const stream = harness.streams[0]

    stream.emitDialog('confirm', 'Proceed?')
    // The host repeats the dialog it still holds when a turned-away nested one closes.
    stream.emitDialog('confirm', 'Proceed?')
    expect(harness.dialogAsks).toHaveLength(1)
    expect(harness.dialogAsks[0].dialog).toEqual({
      type: 'confirm',
      message: 'Proceed?',
      defaultPromptText: '',
      origin: null
    })

    harness.dialogAsks[0].answer({ accept: true, promptText: '' })
    await settle()
    expect(harness.rpcParams('browser.dialogAccept')).toEqual({
      worktree: 'worktree:wt-1',
      page: 'page-1',
      text: ''
    })
  })

  it('drops the ask when the host closes the dialog some other way', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    const stream = harness.streams[0]

    stream.emitDialog('alert', 'Saved')
    stream.emitDialogClosed()
    expect(harness.dialogAsks[0].signal.aborted).toBe(true)

    // The next dialog gets its own ask.
    stream.emitDialog('alert', 'Again')
    expect(harness.dialogAsks).toHaveLength(2)
    harness.dialogAsks[1].answer(null)
    await settle()
    expect(harness.rpcLog).toContain('browser.dialogDismiss')
  })

  // Parked unmount has no effect cleanup left; parking must already have unsubscribed.
  it('leaves nothing subscribed when the pane unmounts while its stream is parked', async () => {
    const harness = createHarness()
    const closeStream = await openStreamAndConfirmReady(harness)

    closeStream()
    const statusWritesWhileParked = harness.statusLog.length

    harness.identity.mounted = false
    harness.lifecycle.dispose()
    harness.streams[0].emitClose()
    harness.streams[0].emitStreamError('too late')
    await vi.advanceTimersByTimeAsync(120_000)

    expect(harness.streams[0].unsubscribeCount).toBe(1)
    expect(harness.statusLog).toHaveLength(statusWritesWhileParked)
    expect(harness.subscribeAttempts).toBe(1)
  })

  // A superseded viewport wait must not steal the live stream token or cancel its ready deadline when it resumes.
  it('drops an attempt superseded while it waited for the viewport', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)

    const viewport = harness.holdNextViewportSize()
    harness.setViewportSize({ width: 1400, height: 900 })
    harness.lifecycle.restartForViewport('page-1')
    await settle()

    // A reopen (tab switch, environment change, Reconnect) supersedes the blocked resize.
    harness.lifecycle.open()
    await settle()
    const supersedingStream = harness.streams.at(-1)!

    viewport.release()
    await settle()

    // The reopen's own stream must still own the pane: its 'ready' has to land.
    supersedingStream.emitReady()
    await settle()
    expect(harness.currentStatusKind).toBe('live')
  })

  it('restarts at the new size when the pane was resized while its stream was opening', async () => {
    const harness = createHarness()
    const subscribe = harness.holdNextSubscribe()
    harness.lifecycle.open()
    await settle()

    harness.setViewportSize({ width: 1400, height: 900 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(false)
    subscribe.release()
    await settle()

    expect(harness.streams.map((stream) => stream.viewportWidth)).toEqual([800, 1400])
    expect(harness.streams[0].unsubscribeCount).toBe(1)
  })

  it('does not clear busy when a superseded viewport restart resolves with no stream', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    harness.setViewportSize({ width: 1200, height: 900 })
    const statusGate = harness.holdNextStatusGet()

    harness.lifecycle.restartForViewport('page-1')
    await settle()

    // The isActive effect re-runs for the same page and bumps the operation generation.
    harness.lifecycle.open()
    await settle()
    harness.streams.at(-1)!.emitReady()
    await settle()
    const busyAfterNewOperation = [...harness.busyLog]

    statusGate.release()
    await settle()

    expect(harness.busyLog).toEqual(busyAfterNewOperation)
  })

  it('does not surface the error of a superseded viewport restart', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    harness.setViewportSize({ width: 1200, height: 900 })
    const statusGate = harness.holdNextStatusGet()

    harness.lifecycle.restartForViewport('page-1')
    await settle()

    harness.lifecycle.open()
    await settle()
    harness.streams.at(-1)!.emitReady()
    await settle()

    statusGate.fail(new Error('stale restart failed'))
    await settle()

    expect(harness.errorLog).not.toContain('stale restart failed')
    expect(harness.currentError).toBeNull()
  })

  it('retires in-flight tab refreshes when a viewport restart supersedes them', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    const refreshToken = harness.lifecycle.tokens.createOperationToken('page-1')!
    const tabShowGate = harness.holdNextTabShow()

    harness.lifecycle.session.scheduleTabInfoRefresh(refreshToken, 100)
    await vi.advanceTimersByTimeAsync(100)
    const titlesBeforeRestart = [...harness.appliedTitles]

    harness.setViewportSize({ width: 1200, height: 900 })
    harness.lifecycle.restartForViewport('page-1')
    tabShowGate.release()
    await settle()

    expect(harness.appliedTitles).toEqual(titlesBeforeRestart)
  })

  it('retires a pre-ready viewer on transport error even without close', async () => {
    const harness = createHarness()
    harness.lifecycle.open()
    await settle()
    const stale = harness.streams[0]
    stale.emitTransportError('runtime_timeout', 'socket hiccup')
    stale.emitReady()
    expect(stale.unsubscribeCount).toBe(1)
    expect(harness.currentStatusKind).toBe('retrying')
    harness.lifecycle.contactRegained()
    harness.lifecycle.contactRegained()
    await settle()
    harness.streams[1].emitReady()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.subscribeAttempts).toBe(2)
    expect(harness.currentStatusKind).toBe('live')
  })

  it('reopens with the same lifecycle after a StrictMode cleanup cycle', async () => {
    const harness = createHarness()
    const closeStream = await openStreamAndConfirmReady(harness)

    harness.identity.mounted = false
    harness.lifecycle.dispose()
    closeStream()
    expect(harness.streams[0].unsubscribeCount).toBe(1)
    harness.identity.mounted = true
    harness.lifecycle.open()
    await settle()

    expect(harness.streams).toHaveLength(2)
    harness.streams[1].emitReady()
    await settle()
    expect(harness.currentStatusKind).toBe('live')
  })

  it('keeps the replacement ready deadline when a superseded subscribe rejects late', async () => {
    const harness = createHarness()
    const staleSubscribe = harness.holdNextSubscribe()
    const closeStaleOpen = harness.lifecycle.open()
    await settle()

    closeStaleOpen()
    harness.lifecycle.open()
    await settle()
    expect(harness.streams).toHaveLength(1)

    staleSubscribe.fail(rpcError('runtime_unavailable', 'stale subscribe failed'))
    await settle()
    await vi.advanceTimersByTimeAsync(400_000)

    expect(harness.reconnectOffered).toBe(true)
  })
})

describe('RemoteBrowserStreamLifecycle reconnect affordance', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not carry a spent offer into the next open', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    harness.failEverySubscribe(rpcError('browser_unavailable', 'legacy host'))
    harness.streams[0].emitEnd()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.reconnectOffered).toBe(true)

    // Assert before ready so only open() can have cleared exhaustion.
    harness.failEverySubscribe(null)
    harness.lifecycle.open()
    await settle()
    expect(harness.reconnectOffered).toBe(false)
  })
})

// Streams may end before ready without throwing; exhaustion must still publish a notice and usable Reconnect.
describe('RemoteBrowserStreamLifecycle silent budget drain', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a failure when the budget drains without any attempt throwing', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)

    for (let round = 0; round < 6; round++) {
      harness.streams.at(-1)!.emitEnd()
      await vi.advanceTimersByTimeAsync(20_000)
    }

    expect(harness.reconnectOffered).toBe(true)
    // Without a message the button cannot render at all.
    expect(harness.currentError).not.toBeNull()
    // A spinner left running over a frozen frame also blocks the pane's input handlers.
    expect(harness.busyLog.at(-1)).toBe(false)
  })
})

// An error and a close can describe the same dropped viewer.
describe('RemoteBrowserStreamLifecycle transport error', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // Cancelling the ready deadline must retain uptime so a following close can refill a healthy stream’s retry budget.
  it('still refills the budget when a close follows a transport error on a healthy stream', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)

    // Spend one budget step: a drop whose retry succeeds.
    harness.streams[0].emitEnd()
    await vi.advanceTimersByTimeAsync(500)
    harness.streams[1].emitReady()
    await settle()

    // Let the replacement prove itself — longer than the window that earns a refill.
    await vi.advanceTimersByTimeAsync(15_000)

    harness.streams[1].emitTransportError('runtime_timeout', 'socket hiccup')
    await settle()
    harness.failEverySubscribe(rpcError('browser_unavailable', 'legacy host'))
    harness.streams[1].emitClose()
    await settle()
    const attemptsAfterClose = harness.subscribeAttempts

    await vi.advanceTimersByTimeAsync(120_000)

    // The transport retry leaves all five bounded retries available.
    expect(harness.subscribeAttempts - attemptsAfterClose).toBe(6)
    expect(harness.reconnectOffered).toBe(true)
  })

  it('survives a long outage, ignores stale close and stops all work on park', async () => {
    const harness = createHarness()
    const park = await openStreamAndConfirmReady(harness)
    harness.failEverySubscribe(rpcError('runtime_unavailable', 'still down'))
    harness.streams[0].emitTransportError('runtime_unavailable', 'socket reset by peer')
    harness.streams[0].emitClose()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(harness.subscribeAttempts).toBe(7)
    expect(harness.currentStatusKind).toBe('retrying')
    expect(harness.currentError).toBeNull()
    harness.failEverySubscribe(null)
    harness.queueSubscribeError(rpcError('browser_unavailable', 'provider starting'))
    harness.lifecycle.contactRegained()
    await settle()
    expect(harness.currentStatusKind).toBe('retrying')
    await vi.advanceTimersByTimeAsync(8_000)
    const replacement = harness.streams[1]
    expect(replacement.pageId).toBe('page-1')
    replacement.emitReady()
    replacement.emitClose()
    park()
    harness.lifecycle.contactRegained()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.subscribeAttempts).toBe(9)
    expect(harness.rpcLog.filter((m) => m === 'browser.tabCreate')).toHaveLength(1)
  })

  it('bounds retries for an unqualified browser error from the stream', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)
    harness.failEverySubscribe(rpcError('browser_error', 'unknown'))
    harness.streams[0].emitStreamError('unknown')
    expect(harness.currentStatusKind).toBe('retrying')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.subscribeAttempts).toBe(6)
    expect(harness.reconnectOffered).toBe(true)
  })

  it('keeps the stored page on helper loss and closes it once on confirmed absence', async () => {
    const harness = createHarness()
    const handle = { environmentId: 'env-1', remotePageId: 'page-1' }
    harness.seedStoredHandle(handle)
    const first = harness.holdNextTabShow()
    harness.lifecycle.open()
    first.fail(
      Object.assign(rpcError('browser_unavailable', 'socket'), { data: { reason: 'transport' } })
    )
    await settle()
    expect(harness.storedHandle).toEqual(handle)
    expect(harness.closedPages).toEqual([])
    const openMiss = harness.holdNextTabShow()
    harness.lifecycle.contactRegained()
    openMiss.fail(rpcError('browser_tab_not_found', 'client-only inventory'))
    await settle()
    expect(harness.storedHandle).toEqual(handle)
    expect(harness.closedPages).toEqual([])
    harness.streams[0].emitReady()
    const legacyMiss = harness.holdNextTabShow()
    harness.streams[0].emitClose()
    legacyMiss.fail(rpcError('browser_tab_not_found', 'client-only inventory'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(harness.closedPages).toEqual([])
    harness.streams[1].emitReady()
    const gone = harness.holdNextTabShow()
    harness.streams[1].emitClose()
    harness.queueSubscribeError(rpcError('browser_tab_not_found', 'gone'))
    gone.fail(rpcError('browser_tab_not_found', 'gone'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.closedPages).toEqual(['page-1'])
    expect(harness.subscribeAttempts).toBe(3)
    expect(harness.rpcLog).not.toContain('browser.tabCreate')
  })
})

// The host can close before subscribe rejects; the armed restart then owns status over the older rejection.
describe('RemoteBrowserStreamLifecycle close racing a rejected subscribe', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not offer reconnect over a restart that is already armed', async () => {
    const harness = createHarness()
    harness.closeThenRejectNextSubscribe()
    harness.lifecycle.open()
    await settle()

    // An older rejection must not briefly show manual Reconnect while automatic recovery owns the pane.
    expect(harness.reconnectOffered).toBe(false)
    expect(harness.busyLog.at(-1)).toBe(true)
    expect(harness.currentError).toBeNull()
  })
})

// Subscribe resolves when sent; a silent host still needs a ready deadline or the pane stays busy without recovery.
describe('RemoteBrowserStreamLifecycle host that never says ready', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not sit busy forever when the host accepts the subscribe and goes silent', async () => {
    const harness = createHarness()
    harness.lifecycle.open()
    await settle()
    expect(harness.streams).toHaveLength(1)

    // Nothing has failed yet, so the pane is right to still be working.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(harness.reconnectOffered).toBe(false)
    expect(harness.busyLog.at(-1)).toBe(true)

    await vi.advanceTimersByTimeAsync(400_000)

    expect(harness.reconnectOffered).toBe(true)
    expect(harness.busyLog.at(-1)).toBe(false)
    expect(harness.currentError).not.toBeNull()
  })

  it('releases the hung subscription rather than leaking it', async () => {
    const harness = createHarness()
    harness.lifecycle.open()
    await settle()

    await vi.advanceTimersByTimeAsync(400_000)

    expect(harness.streams[0].unsubscribeCount).toBeGreaterThan(0)
  })
})

// CDP subscribers evict one another; ready alone must not refill the budget and permit endless flapping.
describe('RemoteBrowserStreamLifecycle flapping host', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops a host that flaps ready-then-end instead of retrying forever', async () => {
    const harness = createHarness()
    await openStreamAndConfirmReady(harness)

    for (let round = 0; round < 8; round++) {
      harness.streams.at(-1)!.emitEnd()
      // Allow backoff to fire without earning a healthy-stream refill.
      await vi.advanceTimersByTimeAsync(9_000)
      harness.streams.at(-1)!.emitReady()
      await settle()
    }

    expect(harness.reconnectOffered).toBe(true)
    expect(harness.busyLog.at(-1)).toBe(false)
  })
})

describe('RemoteBrowserStreamLifecycle fast startup and binary control', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('skips status.get and duplicate tabShow on reopen, coalesces binary acks, and updates viewport in-place', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    expect(harness.rpcLog).toEqual(['browser.tabShow'])
    expect(harness.streams).toHaveLength(1)

    const stream = harness.streams[0]!
    stream.emitReady({ frameAck: true, binaryControl: true })
    await settle()

    // Stream 6 frames: frame 1 acks immediately, subsequent frames coalesce every 2 frames over binary.
    for (let seq = 1; seq <= 6; seq += 1) {
      stream.emitFrame(
        encodeBrowserScreencastFrame({
          opcode: BrowserScreencastOpcode.Frame,
          seq,
          format: 'jpeg',
          metadata: { deviceWidth: 800, deviceHeight: 600 },
          image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
        })
      )
    }
    await vi.advanceTimersByTimeAsync(40)
    const controls = stream.sentBinary
      .map((bytes) => decodeBrowserScreencastControlMessage(bytes))
      .filter((msg) => msg !== null)
    const ackSeqs = controls
      .filter((msg) => msg.opcode === BrowserScreencastOpcode.Ack)
      .map((msg) => msg.seq)
    expect(ackSeqs).toEqual([1, 3, 5, 6])
    expect(harness.rpcLog).toEqual(['browser.tabShow'])

    // Resizing sends an in-place binary UpdateViewport without restarting or unsubscribing the stream.
    harness.syncViewportLog.length = 0
    harness.setViewportSize({ width: 1440, height: 900 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    expect(harness.streams).toHaveLength(1)
    expect(stream.unsubscribeCount).toBe(0)
    // CSS viewport sync waits for host confirmation instead of racing pre-resize geometry.
    expect(harness.syncViewportLog).toEqual([])
    const lastControl = decodeBrowserScreencastControlMessage(stream.sentBinary.at(-1)!)
    expect(lastControl).toMatchObject({
      opcode: BrowserScreencastOpcode.UpdateViewport,
      viewportWidth: 1440,
      viewportHeight: 900,
      deviceScaleFactor: 1,
      mobile: false
    })

    // Host confirmation commits the new viewport, cancels timeout fallback, and triggers CSS viewport sync.
    stream.emitViewportUpdated({
      viewportWidth: 1440,
      viewportHeight: 900,
      deviceScaleFactor: 1,
      mobile: false
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(harness.streams).toHaveLength(1)
    expect(harness.syncViewportLog).toEqual(['page-1'])
  })

  it('falls back to reopening the stream when binary UpdateViewport send fails over transport', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    const firstStream = harness.streams[0]!
    firstStream.emitReady({ frameAck: true, binaryControl: true })
    await settle()

    harness.setTrySendBinaryResult(false)
    harness.setViewportSize({ width: 1440, height: 900 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    await settle()

    expect(firstStream.unsubscribeCount).toBe(1)
    expect(harness.streams).toHaveLength(2)
    expect(harness.streams[1]!.viewportWidth).toBe(1440)
  })

  it('confirms binary UpdateViewport from resized frames on older hosts and reopens if unconfirmed', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    const firstStream = harness.streams[0]!
    firstStream.emitReady({ frameAck: true, binaryControl: true })
    await settle()
    harness.syncViewportLog.length = 0

    // Older #54108 host omits viewportUpdated; observing a resized frame confirms the update.
    harness.setViewportSize({ width: 1280, height: 720 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    expect(harness.syncViewportLog).toEqual([])
    firstStream.emitFrame(
      encodeBrowserScreencastFrame({
        opcode: BrowserScreencastOpcode.Frame,
        seq: 1,
        format: 'jpeg',
        metadata: { deviceWidth: 1280, deviceHeight: 720 },
        image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      })
    )
    await vi.advanceTimersByTimeAsync(15_000)
    expect(harness.streams).toHaveLength(1)
    expect(harness.syncViewportLog).toEqual(['page-1'])

    // If a subsequent resize is silently dropped by the host, timeout falls back to reopening.
    harness.setViewportSize({ width: 1600, height: 900 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle()
    expect(firstStream.unsubscribeCount).toBe(1)
    expect(harness.streams).toHaveLength(2)
    expect(harness.streams[1]!.viewportWidth).toBe(1600)
  })

  it('does not confirm a later device change from a delayed frame matching an earlier unconfirmed size', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    const stream = harness.streams[0]!
    stream.emitReady({ frameAck: true, binaryControl: true })
    await settle()
    harness.syncViewportLog.length = 0

    // From confirmed 800x600 desktop, request 900x600 desktop, then 900x600 mobile before #1 confirms.
    harness.setViewportSize({ width: 900, height: 600 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    harness.setViewportSize({
      width: 900,
      height: 600,
      device: { deviceScaleFactor: 2, mobile: true }
    })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)

    // Delayed 900x600 desktop frame must not confirm the 900x600 mobile request or trigger CSS sync.
    stream.emitFrame(
      encodeBrowserScreencastFrame({
        opcode: BrowserScreencastOpcode.Frame,
        seq: 1,
        format: 'jpeg',
        metadata: { deviceWidth: 900, deviceHeight: 600 },
        image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
      })
    )
    expect(harness.syncViewportLog).toEqual([])

    // Explicit viewportUpdated with matching device settings confirms the mobile request.
    stream.emitViewportUpdated({
      viewportWidth: 900,
      viewportHeight: 600,
      deviceScaleFactor: 2,
      mobile: true
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(harness.streams).toHaveLength(1)
    expect(harness.syncViewportLog).toEqual(['page-1'])
  })

  it('recovers automatically via bounded restart on transient viewportUpdateFailed and exhausts budget on persistent failure', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    const firstStream = harness.streams[0]!
    firstStream.emitReady({ frameAck: true, binaryControl: true })
    await settle()
    // Earn healthy uptime before the transient failure.
    await vi.advanceTimersByTimeAsync(15_000)

    harness.setViewportSize({ width: 1440, height: 900 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    const sentControl = decodeBrowserScreencastControlMessage(firstStream.sentBinary.at(-1)!)
    expect(sentControl).toMatchObject({
      opcode: BrowserScreencastOpcode.UpdateViewport,
      viewportWidth: 1440,
      viewportHeight: 900
    })
    const requestId =
      sentControl && sentControl.opcode === BrowserScreencastOpcode.UpdateViewport
        ? sentControl.requestId
        : undefined
    expect(requestId).toBeGreaterThan(0)

    // Transient CDP viewport failure schedules bounded recovery instead of permanently stopping.
    firstStream.emitViewportUpdateFailed('CDP metrics override failed', requestId)
    await settle()
    expect(firstStream.unsubscribeCount).toBe(1)
    expect(harness.currentStatusKind).toBe('retrying')
    expect(harness.reconnectOffered).toBe(false)

    // Backoff fires and reopens at the requested viewport automatically.
    await vi.advanceTimersByTimeAsync(500)
    expect(harness.streams).toHaveLength(2)
    expect(harness.streams[1]!.viewportWidth).toBe(1440)
    harness.streams[1]!.emitReady({ frameAck: true, binaryControl: true })
    await settle()
    expect(harness.currentStatusKind).toBe('live')

    // Remaining 4 backoff attempts without earning healthy uptime drain the bounded 5-attempt ladder and stop.
    for (let round = 0; round < 5; round += 1) {
      const streamsBefore = harness.streams.length
      const current = harness.streams.at(-1)!
      harness.setViewportSize({ width: 1000 + round * 50, height: 700 })
      expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
      const control = decodeBrowserScreencastControlMessage(current.sentBinary.at(-1)!)
      const reqId =
        control && control.opcode === BrowserScreencastOpcode.UpdateViewport
          ? control.requestId
          : undefined
      current.emitViewportUpdateFailed('persistent CDP error', reqId)
      await vi.advanceTimersByTimeAsync(9_000)
      if (round < 4) {
        expect(harness.streams).toHaveLength(streamsBefore + 1)
        harness.streams.at(-1)!.emitReady({ frameAck: true, binaryControl: true })
        await settle()
      } else {
        expect(harness.streams).toHaveLength(streamsBefore)
      }
    }
    expect(harness.currentStatusKind).toBe('stopped')
    expect(harness.reconnectOffered).toBe(true)
  })

  it('correlates overlapping resizes by requestId so stale confirmations or failures cannot resolve newer requests', async () => {
    const harness = createHarness({ supportsScreencast: () => true })
    harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    harness.lifecycle.open()
    await settle()
    const stream = harness.streams[0]!
    stream.emitReady({ frameAck: true, binaryControl: true })
    await settle()
    harness.syncViewportLog.length = 0

    // Overlapping A -> B -> A sequence: request 1 and request 3 share 1000x700 dimensions.
    harness.setViewportSize({ width: 1000, height: 700 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    const req1 = decodeBrowserScreencastControlMessage(stream.sentBinary.at(-1)!)
    const id1 = req1 && req1.opcode === BrowserScreencastOpcode.UpdateViewport ? req1.requestId : 0

    harness.setViewportSize({ width: 1200, height: 800 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)

    harness.setViewportSize({ width: 1000, height: 700 })
    expect(harness.lifecycle.restartForViewport('page-1')).toBe(true)
    const req3 = decodeBrowserScreencastControlMessage(stream.sentBinary.at(-1)!)
    const id3 = req3 && req3.opcode === BrowserScreencastOpcode.UpdateViewport ? req3.requestId : 0
    expect(id3).toBeGreaterThan(id1 ?? 0)

    // Stale confirmation and stale failure from request 1 must both be ignored.
    stream.emitViewportUpdated({
      viewportWidth: 1000,
      viewportHeight: 700,
      deviceScaleFactor: 1,
      mobile: false,
      requestId: id1
    })
    stream.emitViewportUpdateFailed('stale failure', id1)
    await settle()
    expect(harness.syncViewportLog).toEqual([])
    expect(harness.streams).toHaveLength(1)
    expect(harness.currentStatusKind).toBe('live')

    // Matching request 3 confirms and triggers CSS viewport sync without reopening.
    stream.emitViewportUpdated({
      viewportWidth: 1000,
      viewportHeight: 700,
      deviceScaleFactor: 1,
      mobile: false,
      requestId: id3
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(harness.streams).toHaveLength(1)
    expect(harness.syncViewportLog).toEqual(['page-1'])
  })

  it('surfaces real forbidden refusals without masking them as unreachable or retrying', async () => {
    const refusalMessage = 'A teammate only uses their own computer.'
    const callRpc = async (_target: unknown, method: string): Promise<unknown> => {
      if (method === 'status.get') {
        return { capabilities: ['browser.screencast.v1'] }
      }
      if (method === 'browser.tabShow') {
        throw rpcError('forbidden', refusalMessage)
      }
      return {}
    }
    const openHarness = createHarness({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub answers each method with the reply shape its caller reads.
      callRpc: callRpc as NonNullable<Parameters<typeof createHarness>[0]>['callRpc']
    })
    openHarness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'page-1' })

    openHarness.lifecycle.open()
    await settle()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(openHarness.currentStatusKind).toBe('stopped')
    expect(openHarness.currentError).toBe(refusalMessage)
    expect(openHarness.subscribeAttempts).toBe(0)

    const restartHarness = createHarness()
    await openStreamAndConfirmReady(restartHarness)
    restartHarness.failEverySubscribe(rpcError('forbidden', refusalMessage))
    const attemptsBeforeDrop = restartHarness.subscribeAttempts
    restartHarness.streams[0]!.emitEnd()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(restartHarness.currentStatusKind).toBe('stopped')
    expect(restartHarness.currentError).toBe(refusalMessage)
    expect(restartHarness.subscribeAttempts - attemptsBeforeDrop).toBe(1)

    const streamErrorHarness = createHarness()
    await openStreamAndConfirmReady(streamErrorHarness)
    streamErrorHarness.streams[0]!.emitTransportError('forbidden', refusalMessage)
    await settle()

    expect(streamErrorHarness.currentStatusKind).toBe('stopped')
    expect(streamErrorHarness.currentError).toBe(refusalMessage)
  })
})
