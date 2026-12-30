import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserScreencastOpcode,
  decodeBrowserScreencastControlMessage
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

  it('reopens a failed dialog answer without replaying it after the host moves on', async () => {
    const harness = createHarness()
    const close = await openStreamAndConfirmReady(harness)
    try {
      const stream = harness.streams[0]
      const firstReply = harness.holdNextDialogAnswer()
      stream.emitDialog('prompt', 'Choose a name')
      harness.dialogAsks[0].answer({ accept: true, promptText: 'Avery' })
      await settle()

      firstReply.fail(rpcError('runtime_unavailable', 'Answer reply lost'))
      await settle()
      stream.emitDialog('prompt', 'Choose a name')

      expect(harness.dialogAsks.map(({ dialog }) => dialog.defaultPromptText)).toEqual([
        '',
        'Avery'
      ])
      expect(harness.rpcLog.filter((method) => method === 'browser.dialogAccept')).toHaveLength(1)

      const retryReply = harness.holdNextDialogAnswer()
      harness.dialogAsks[1].answer({ accept: true, promptText: 'Avery' })
      await settle()
      expect(harness.rpcParams('browser.dialogAccept')).toEqual({
        worktree: 'worktree:wt-1',
        page: 'page-1',
        text: 'Avery'
      })

      stream.emitDialogClosed()
      stream.emitDialog('confirm', 'Continue?')
      retryReply.fail(rpcError('runtime_unavailable', 'Retry reply lost'))
      await settle()

      expect(
        harness.dialogAsks.map(({ dialog, signal }) => [dialog.message, signal.aborted])
      ).toEqual([
        ['Choose a name', true],
        ['Choose a name', true],
        ['Continue?', false]
      ])
    } finally {
      close()
    }
  })

  it('does not ask again after the host refuses a dialog answer for good', async () => {
    const harness = createHarness()
    const close = await openStreamAndConfirmReady(harness)
    try {
      const reply = harness.holdNextDialogAnswer()
      harness.streams[0].emitDialog('confirm', 'Continue?')
      harness.dialogAsks[0].answer({ accept: true, promptText: '' })
      await settle()

      reply.fail(rpcError('forbidden', 'Not allowed'))
      await settle()

      expect(harness.dialogAsks).toHaveLength(1)
    } finally {
      close()
    }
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
})

// An error and a close can describe the same dropped viewer.
describe('RemoteBrowserStreamLifecycle transport error', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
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
