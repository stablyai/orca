import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import type { AiVaultSearchStatus } from '#shared/ai-vault/search/ai-vault-search-types'
import { unavailableSessionSearchStatus } from '#shared/ai-vault/search/ai-vault-search-unavailable-status'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { AiVaultServiceIdleRetirement } from './session-scanner-service-client-state'
import {
  AI_VAULT_SERVICE_PROTOCOL_VERSION,
  type AiVaultServiceRequestBody,
  type AiVaultSessionSearchInit
} from './session-scanner-service-protocol'
import { FakeChild, fakeProcess } from './session-scanner-service-fake-child.test-fixture'

const TIMEOUT = 'AI Vault service timed out after 15000ms.'

function startClient(
  children: FakeChild[],
  options: {
    sessionSearch?: AiVaultSessionSearchInit | null
    idleTimeoutMs?: number
    backgroundReconcileMs?: number
  } = {}
): AiVaultScannerServiceClient {
  return new AiVaultScannerServiceClient({
    processFactory: () => {
      const child = new FakeChild()
      children.push(child)
      // The client attaches its listeners synchronously after the factory returns.
      queueMicrotask(() =>
        child.emit('message', {
          type: 'ready',
          protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
          pid: children.length
        })
      )
      return fakeProcess(child)
    },
    init: () => ({ sessionParseCache: null, sessionSearch: options.sessionSearch ?? null }),
    ...(options.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: options.idleTimeoutMs }),
    ...(options.backgroundReconcileMs === undefined
      ? {}
      : { backgroundReconcileMs: options.backgroundReconcileMs })
  })
}

function searchInit(enabled: boolean): AiVaultSessionSearchInit {
  return {
    databasePath: '/tmp/search.db',
    settings: { enabled, historyDays: null },
    roots: {}
  }
}

function settledSearchStatus(generation: number): AiVaultSearchStatus {
  return {
    enabled: true,
    phase: 'current',
    filesIndexed: 12,
    filesDue: 0,
    filesFailed: 0,
    degradedRoots: [],
    lastReconcileAt: 1_000,
    lastSweepCompletedAt: 1_000,
    generation
  }
}

function readInitEpoch(child: FakeChild): number {
  const init = child.sent.find(
    (message): message is { type: 'init'; sessionSearch: { epoch: number } } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'init'
  )
  if (!init?.sessionSearch?.epoch) {
    throw new Error('init message missing sessionSearch epoch')
  }
  return init.sessionSearch.epoch
}

function searchStatusRequests(child: FakeChild): { type: 'request'; id: number }[] {
  return child.sent.filter(
    (message): message is { type: 'request'; id: number } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'request' &&
      'operation' in message &&
      message.operation === 'searchStatus'
  )
}

function findLastRequest(
  child: FakeChild,
  operation: string
): { type: 'request'; id: number; operation: string } {
  const sent = child.sent.findLast(
    (message): message is { type: 'request'; id: number; operation: string } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'request' &&
      'operation' in message &&
      message.operation === operation
  )
  if (!sent) {
    throw new Error(`${operation} request was not sent`)
  }
  return sent
}

function requestOutcome(
  client: AiVaultScannerServiceClient,
  body: AiVaultServiceRequestBody,
  signal?: AbortSignal
): Promise<string> {
  return client.request(body, signal).then(
    () => 'resolved',
    (error: Error) => error.message
  )
}

function emitError(child: FakeChild, id: number, message: string): void {
  child.emit('message', { type: 'error', id, message, retryable: false })
}

function emitResult(child: FakeChild, id: number, operation: string, value: unknown): void {
  child.emit('message', { type: 'result', id, operation, value })
}

function emitSearchState(
  child: FakeChild,
  idle: boolean,
  status: AiVaultSearchStatus,
  epoch: number
): void {
  child.emit('message', { type: 'searchState', idle, status, epoch })
}

function emitShutdownCheck(child: FakeChild, waitMs: number): Promise<void> {
  return vi.advanceTimersByTimeAsync(waitMs - 1).then(async () => {
    expect(child.sent).not.toContainEqual({ type: 'shutdown' })
    await vi.advanceTimersByTimeAsync(1)
    expect(child.sent).toContainEqual({ type: 'shutdown' })
  })
}

// Titles honor the child's abort signal, so the real child acknowledges a cancel; subagents and
// first-prompt reads do not.
const TITLES: AiVaultServiceRequestBody = {
  type: 'request',
  operation: 'titles',
  requests: [{ agent: 'claude', sessionId: 'session', transcriptPath: '/sessions/session.jsonl' }]
}

/** Sends a request through the newest child and returns its id plus how the call ended. */
async function sendSlowRequest(
  client: AiVaultScannerServiceClient,
  children: FakeChild[],
  request: AiVaultServiceRequestBody
): Promise<{ id: number; outcome: Promise<string> }> {
  const outcome = client.request(request).then(
    () => 'resolved',
    (error: Error) => error.message
  )
  // Lets the child report ready; the request deadline starts once the child has the request.
  await vi.advanceTimersByTimeAsync(0)
  const child = children.at(-1)!
  const sent = child.sent.findLast(
    (message): message is { type: 'request'; id: number } =>
      typeof message === 'object' &&
      message !== null &&
      'type' in message &&
      message.type === 'request'
  )
  if (!sent) {
    throw new Error('request was not sent')
  }
  return { id: sent.id, outcome }
}

afterEach(() => {
  setActiveSink(null)
  vi.useRealTimers()
})

describe('AiVaultScannerServiceClient request deadlines', () => {
  it('fails only the overdue request while the child acknowledges the cancel, so it never restarts', async () => {
    vi.useFakeTimers()
    const spans: unknown[] = []
    setActiveSink({ push: (record) => spans.push(record), flush() {}, close() {} })
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      // More overdue requests than the restart circuit's three faults per minute.
      for (let round = 0; round < 4; round++) {
        const { id, outcome } = await sendSlowRequest(client, children, TITLES)
        await vi.advanceTimersByTimeAsync(15_000)
        await expect(outcome).resolves.toBe(TIMEOUT)
        expect(children[0]!.sent).toContainEqual({ type: 'cancel', id })
        await vi.advanceTimersByTimeAsync(500)
        // A cancelled read either unwinds with an error or finishes first; both release the lane.
        children[0]!.emit(
          'message',
          round % 2 === 0
            ? { type: 'error', id, message: 'cancelled', retryable: true }
            : { type: 'result', id, operation: 'titles', value: { titles: [] } }
        )
      }
      expect(spans).toContainEqual(
        expect.objectContaining({
          name: 'aiVault.service.requestTimeout',
          attributes: { operation: 'titles' }
        })
      )
      expect(children).toHaveLength(1)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      expect(children[0]!.killed).toBe(false)

      const { id, outcome } = await sendSlowRequest(client, children, TITLES)
      children[0]!.emit('message', {
        type: 'result',
        id,
        operation: 'titles',
        value: { titles: [] }
      })
      await expect(outcome).resolves.toBe('resolved')
    } finally {
      client.dispose()
    }
  })

  it('retires a child that does not acknowledge the cancel and moves queued requests on', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = startClient(children)
    try {
      const hung = await sendSlowRequest(client, children, TITLES)
      void client.request(TITLES).catch(() => undefined)
      await vi.advanceTimersByTimeAsync(15_000)
      await expect(hung.outcome).resolves.toBe(TIMEOUT)
      expect(children[0]!.sent).toContainEqual({ type: 'cancel', id: hung.id })
      await vi.advanceTimersByTimeAsync(1_999)
      expect(children[0]!.sent).not.toContainEqual({ type: 'shutdown' })
      await vi.advanceTimersByTimeAsync(1)
      expect(children[0]!.sent).toContainEqual({ type: 'shutdown' })

      // The queued call is sent to the replacement child rather than waiting on the hung one.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(children).toHaveLength(2)
      expect(children[1]!.sent).toContainEqual(
        expect.objectContaining({ type: 'request', operation: 'titles' })
      )
    } finally {
      client.dispose()
    }
  })

  it('shortens an armed idle retirement timer when a shorter timeout is scheduled', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    // Equal and longer deadlines must leave the existing timer untouched.
    const unchangedRetirement = new AiVaultServiceIdleRetirement()
    const unchangedInitial = vi.fn()
    const laterRetire = vi.fn()
    unchangedRetirement.schedule(false, 300_000, unchangedInitial)
    await vi.advanceTimersByTimeAsync(500)
    unchangedRetirement.schedule(false, 300_000, laterRetire)
    unchangedRetirement.schedule(false, 600_000, laterRetire)
    await vi.advanceTimersByTimeAsync(299_499)
    expect(unchangedInitial).not.toHaveBeenCalled()
    expect(laterRetire).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(unchangedInitial).toHaveBeenCalledTimes(1)
    expect(laterRetire).not.toHaveBeenCalled()

    // A strictly shorter deadline re-arms relative to the preserved idleSince, firing at elapsed 1000ms.
    const shortenedRetirement = new AiVaultServiceIdleRetirement()
    const initialRetire = vi.fn()
    const shorterRetire = vi.fn()
    shortenedRetirement.schedule(false, 300_000, initialRetire)
    await vi.advanceTimersByTimeAsync(600)
    shortenedRetirement.schedule(false, 1_000, shorterRetire)
    await vi.advanceTimersByTimeAsync(399)
    expect(shorterRetire).not.toHaveBeenCalled()
    expect(initialRetire).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(shorterRetire).toHaveBeenCalledTimes(1)
    expect(initialRetire).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300_000)
    expect(initialRetire).not.toHaveBeenCalled()
  })

  it('tracks idle retirement deadlines with a monotonic clock across wall-clock jumps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    // Forward wall-clock jump must not block shortening an armed timer.
    const forward = new AiVaultServiceIdleRetirement()
    const forwardInitial = vi.fn()
    const forwardShort = vi.fn()
    forward.schedule(false, 300_000, forwardInitial)
    vi.setSystemTime(600_000)
    forward.schedule(false, 1_000, forwardShort)
    await vi.advanceTimersByTimeAsync(999)
    expect(forwardShort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(forwardShort).toHaveBeenCalledTimes(1)
    expect(forwardInitial).not.toHaveBeenCalled()

    // Backward wall-clock jump must not inflate remaining idle time after pausing.
    vi.setSystemTime(1_000_000)
    const backward = new AiVaultServiceIdleRetirement()
    const backwardRetire = vi.fn()
    backward.schedule(false, 300_000, backwardRetire)
    await vi.advanceTimersByTimeAsync(100_000)
    backward.pause()
    vi.setSystemTime(400_000)
    backward.schedule(false, 300_000, backwardRetire)
    await vi.advanceTimersByTimeAsync(199_999)
    expect(backwardRetire).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(backwardRetire).toHaveBeenCalledTimes(1)
  })

  it('serves settled searchStatus from cache while child is alive without resetting idle retirement or background wake', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    // Case 1: configured but disabled sessionSearch while child is alive.
    const disabledChildren: FakeChild[] = []
    const disabledClient = startClient(disabledChildren, {
      sessionSearch: searchInit(false),
      idleTimeoutMs: 300_000
    })
    try {
      const { id, outcome } = await sendSlowRequest(disabledClient, disabledChildren, TITLES)
      emitResult(disabledChildren[0]!, id, 'titles', { titles: [] })
      await expect(outcome).resolves.toBe('resolved')

      await vi.advanceTimersByTimeAsync(200_000)
      const disabledFirst = disabledClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      const disabledSecond = disabledClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      // Catch rejections if the test fails while these are still in flight on dispose().
      disabledFirst.catch(() => undefined)
      disabledSecond.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(disabledChildren[0]!)).toHaveLength(0)
      await expect(disabledFirst).resolves.toEqual(unavailableSessionSearchStatus())
      await expect(disabledSecond).resolves.toEqual(unavailableSessionSearchStatus())

      await emitShutdownCheck(disabledChildren[0]!, 100_000)
    } finally {
      disabledClient.dispose()
    }

    // Case 2: enabled sessionSearch during a 15s backgroundWake (sweeping + settled).
    const enabledChildren: FakeChild[] = []
    const enabledClient = startClient(enabledChildren, {
      sessionSearch: searchInit(true),
      idleTimeoutMs: 300_000,
      backgroundReconcileMs: 600_000
    })
    try {
      const wakeCall = await sendSlowRequest(enabledClient, enabledChildren, TITLES)
      const epoch1 = readInitEpoch(enabledChildren[0]!)
      emitResult(enabledChildren[0]!, wakeCall.id, 'titles', { titles: [] })
      await expect(wakeCall.outcome).resolves.toBe('resolved')

      emitSearchState(enabledChildren[0]!, true, settledSearchStatus(1), epoch1)
      await vi.advanceTimersByTimeAsync(300_000)
      expect(enabledChildren[0]!.sent).toContainEqual({ type: 'shutdown' })

      // Background reconcile wakes child 2 with backgroundWake = true.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(enabledChildren).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(0)
      const child2 = enabledChildren[1]!
      const epoch2 = readInitEpoch(child2)

      // While sweeping (cachedStatus is null), searchStatus hits child 2 without clearing backgroundWake.
      const sweepingStatus = { ...settledSearchStatus(2), phase: 'indexing' as const, filesDue: 3 }
      emitSearchState(child2, false, sweepingStatus, epoch2)
      const sweepingPromise = enabledClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      await vi.advanceTimersByTimeAsync(0)
      const sentDuringSweep = searchStatusRequests(child2)
      expect(sentDuringSweep).toHaveLength(1)
      emitResult(child2, sentDuringSweep[0]!.id, 'searchStatus', sweepingStatus)
      await expect(sweepingPromise).resolves.toEqual(sweepingStatus)

      // Once settled, backgroundWake keeps the idle timeout at 15s and cachedStatus serves repeats.
      const status2 = settledSearchStatus(2)
      emitSearchState(child2, true, status2, epoch2)
      await vi.advanceTimersByTimeAsync(5_000)
      const settledFirst = enabledClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      const settledSecond = enabledClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      settledFirst.catch(() => undefined)
      settledSecond.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child2)).toHaveLength(1)
      await expect(settledFirst).resolves.toEqual(status2)
      await expect(settledSecond).resolves.toEqual(status2)

      await emitShutdownCheck(child2, 10_000)
    } finally {
      enabledClient.dispose()
    }

    // Case 3: uncached searchStatus in flight across the idle deadline preserves idleSince (pause, not clear or omitted).
    const unconfiguredChildren: FakeChild[] = []
    const unconfiguredClient = startClient(unconfiguredChildren, {
      sessionSearch: null,
      idleTimeoutMs: 300_000
    })
    try {
      const wakeCall = await sendSlowRequest(unconfiguredClient, unconfiguredChildren, TITLES)
      emitResult(unconfiguredChildren[0]!, wakeCall.id, 'titles', { titles: [] })
      await expect(wakeCall.outcome).resolves.toBe('resolved')

      await vi.advanceTimersByTimeAsync(295_000)
      const statusPromise = unconfiguredClient.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      await vi.advanceTimersByTimeAsync(0)
      const sent = searchStatusRequests(unconfiguredChildren[0]!)
      expect(sent).toHaveLength(1)

      // Timer must stay paused across t=300_000 while searchStatus is still in flight.
      await vi.advanceTimersByTimeAsync(6_000)
      expect(unconfiguredChildren[0]!.sent).not.toContainEqual({ type: 'shutdown' })

      const reply = settledSearchStatus(1)
      emitResult(unconfiguredChildren[0]!, sent[0]!.id, 'searchStatus', reply)
      await expect(statusPromise).resolves.toEqual(reply)

      // Because idleSince stayed 0, settling at t=301_000 retires immediately.
      await vi.advanceTimersByTimeAsync(0)
      expect(unconfiguredChildren[0]!.sent).toContainEqual({ type: 'shutdown' })
    } finally {
      unconfiguredClient.dispose()
    }

    // Case 4: non-searchStatus request during a 15s backgroundWake clears backgroundWake and resets idle retirement.
    const interactiveWakeChildren: FakeChild[] = []
    const interactiveWakeClient = startClient(interactiveWakeChildren, {
      sessionSearch: searchInit(true),
      idleTimeoutMs: 300_000,
      backgroundReconcileMs: 600_000
    })
    try {
      const initialCall = await sendSlowRequest(
        interactiveWakeClient,
        interactiveWakeChildren,
        TITLES
      )
      const epoch1 = readInitEpoch(interactiveWakeChildren[0]!)
      emitResult(interactiveWakeChildren[0]!, initialCall.id, 'titles', { titles: [] })
      await expect(initialCall.outcome).resolves.toBe('resolved')
      emitSearchState(interactiveWakeChildren[0]!, true, settledSearchStatus(1), epoch1)
      await vi.advanceTimersByTimeAsync(300_000)
      expect(interactiveWakeChildren[0]!.sent).toContainEqual({ type: 'shutdown' })

      await vi.advanceTimersByTimeAsync(600_000)
      await vi.advanceTimersByTimeAsync(0)
      const wakeChild = interactiveWakeChildren[1]!
      const epoch2 = readInitEpoch(wakeChild)
      emitSearchState(wakeChild, true, settledSearchStatus(2), epoch2)
      await vi.advanceTimersByTimeAsync(5_000)

      const interactiveCall = await sendSlowRequest(
        interactiveWakeClient,
        interactiveWakeChildren,
        TITLES
      )
      emitResult(wakeChild, interactiveCall.id, 'titles', { titles: [] })
      await expect(interactiveCall.outcome).resolves.toBe('resolved')

      // Must not retire at the old 15s wake deadline; waits the full 300s idle timeout.
      await vi.advanceTimersByTimeAsync(20_000)
      expect(wakeChild.sent).not.toContainEqual({ type: 'shutdown' })
      await emitShutdownCheck(wakeChild, 280_000)
    } finally {
      interactiveWakeClient.dispose()
    }
  })

  it('does not unsettle search cache on queue-full or serve stale status behind pending search mutations', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const children: FakeChild[] = []
    const client = startClient(children, {
      sessionSearch: searchInit(true),
      idleTimeoutMs: 300_000
    })
    try {
      const wake = await sendSlowRequest(client, children, TITLES)
      const child = children[0]!
      const epoch = readInitEpoch(child)
      emitResult(child, wake.id, 'titles', { titles: [] })
      await expect(wake.outcome).resolves.toBe('resolved')

      const settled = settledSearchStatus(1)
      emitSearchState(child, true, settled, epoch)

      // Fill the 16-call budget with titles requests so mutations hit queue-full.
      const fillers = Array.from({ length: 16 }, () => client.request(TITLES))
      fillers.forEach((promise) => promise.catch(() => undefined))
      await vi.advanceTimersByTimeAsync(0)
      await expect(
        client.request({ type: 'request', operation: 'searchReconcile' })
      ).rejects.toThrow('AI Vault service queue is full.')
      await expect(client.request({ type: 'request', operation: 'searchClear' })).rejects.toThrow(
        'AI Vault service queue is full.'
      )

      // Queue-full rejections must leave settled cachedStatus intact and zero searchStatus IPC sent.
      const afterFull = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      afterFull.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child)).toHaveLength(0)
      await expect(afterFull).resolves.toEqual(settled)

      // Drain fillers so we can test active searchClear and queued searchReconcile.
      const titleSent = child.sent.filter(
        (message): message is { type: 'request'; id: number; operation: string } =>
          typeof message === 'object' &&
          message !== null &&
          'type' in message &&
          message.type === 'request' &&
          'operation' in message &&
          message.operation === 'titles' &&
          'id' in message &&
          typeof message.id === 'number' &&
          message.id !== wake.id
      )
      for (const req of titleSent) {
        emitResult(child, req.id, 'titles', { titles: [] })
      }
      await vi.advanceTimersByTimeAsync(0)
      // Remaining fillers sit in queue; drain them as they dispatch.
      for (let i = 0; i < 16; i++) {
        await vi.advanceTimersByTimeAsync(0)
        const nextTitle = findLastRequest(child, 'titles')
        if (nextTitle.id !== wake.id) {
          emitResult(child, nextTitle.id, 'titles', { titles: [] })
        }
      }
      await Promise.allSettled(fillers)

      // Active searchClear + queued searchReconcile: stale same-epoch idle searchState must not be served.
      const clearPromise = client.request({ type: 'request', operation: 'searchClear' })
      const reconcilePromise = client.request({ type: 'request', operation: 'searchReconcile' })
      await vi.advanceTimersByTimeAsync(0)
      const clearMsg = findLastRequest(child, 'searchClear')
      expect(clearMsg).toBeDefined()
      emitSearchState(child, true, settled, epoch)

      const behindClear = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      behindClear.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      // Finish searchClear so queued searchReconcile becomes active; searchStatus must still wait behind it.
      emitResult(child, clearMsg.id, 'searchClear', null)
      await clearPromise
      await vi.advanceTimersByTimeAsync(0)
      const reconcileMsg = findLastRequest(child, 'searchReconcile')
      expect(reconcileMsg).toBeDefined()
      emitSearchState(child, true, settled, epoch)

      const behindReconcile = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      behindReconcile.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child)).toHaveLength(0)

      emitResult(child, reconcileMsg.id, 'searchReconcile', null)
      await reconcilePromise
      await vi.advanceTimersByTimeAsync(0)

      const firstStatus = searchStatusRequests(child)
      expect(firstStatus).toHaveLength(1)
      const fresh = settledSearchStatus(2)
      emitResult(child, firstStatus[0]!.id, 'searchStatus', fresh)
      await expect(behindClear).resolves.toEqual(fresh)
      await vi.advanceTimersByTimeAsync(0)
      const allStatuses = searchStatusRequests(child)
      expect(allStatuses).toHaveLength(2)
      emitResult(child, allStatuses[1]!.id, 'searchStatus', fresh)
      await expect(behindReconcile).resolves.toEqual(fresh)
    } finally {
      client.dispose()
    }
  })

  it('ignores stale idle searchState while searchClear fails and settles active searchReconcile only on result', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)

    const children: FakeChild[] = []
    const client = startClient(children, {
      sessionSearch: searchInit(true),
      idleTimeoutMs: 300_000
    })
    try {
      const wake = await sendSlowRequest(client, children, TITLES)
      const child = children[0]!
      const epoch = readInitEpoch(child)
      emitResult(child, wake.id, 'titles', { titles: [] })
      await expect(wake.outcome).resolves.toBe('resolved')

      const stale = settledSearchStatus(1)
      emitSearchState(child, true, stale, epoch)

      // Subcase A: searchClear active -> stale idle:true arrives -> searchClear fails without idle:false.
      const clearOutcome = requestOutcome(client, { type: 'request', operation: 'searchClear' })
      await vi.advanceTimersByTimeAsync(0)
      const clearMsg = findLastRequest(child, 'searchClear')
      emitSearchState(child, true, stale, epoch)
      emitError(child, clearMsg.id, 'clear failed')
      await expect(clearOutcome).resolves.toBe('clear failed')

      // Stale pre-clear status must NOT be cached; searchStatus must hit the child.
      const afterClearFail = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      afterClearFail.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      const sentAfterClear = searchStatusRequests(child)
      expect(sentAfterClear).toHaveLength(1)
      const postFail = settledSearchStatus(2)
      emitResult(child, sentAfterClear[0]!.id, 'searchStatus', postFail)
      await expect(afterClearFail).resolves.toEqual(postFail)

      // Subcase B: active searchReconcile emits idle:false -> idle:true(s3) -> result; must settle with s3 and retire.
      const reconcileOk = client.request({ type: 'request', operation: 'searchReconcile' })
      await vi.advanceTimersByTimeAsync(0)
      const recOkMsg = findLastRequest(child, 'searchReconcile')
      const s3 = settledSearchStatus(3)
      emitSearchState(child, false, { ...s3, phase: 'indexing', filesDue: 1 }, epoch)
      emitSearchState(child, true, s3, epoch)
      emitResult(child, recOkMsg.id, 'searchReconcile', null)
      await reconcileOk
      await vi.advanceTimersByTimeAsync(0)

      const cachedAfterRec = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      cachedAfterRec.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child)).toHaveLength(1)
      await expect(cachedAfterRec).resolves.toEqual(s3)

      // Subcase C: active searchReconcile holds idle:true(s3), then fails -> must stay unsettled.
      const recFailOutcome = requestOutcome(client, {
        type: 'request',
        operation: 'searchReconcile'
      })
      await vi.advanceTimersByTimeAsync(0)
      const recFailMsg = findLastRequest(child, 'searchReconcile')
      emitSearchState(child, true, s3, epoch)
      emitError(child, recFailMsg.id, 'reconcile failed')
      await expect(recFailOutcome).resolves.toBe('reconcile failed')

      const afterRecFail = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      afterRecFail.catch(() => undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child)).toHaveLength(2)
      emitResult(child, searchStatusRequests(child)[1]!.id, 'searchStatus', s3)
      await expect(afterRecFail).resolves.toEqual(s3)

      // Settling after Subcase C allows idle retirement at 300_000ms.
      const s4 = settledSearchStatus(4)
      emitSearchState(child, true, s4, epoch)

      // Subcase D: unrelated active interactive call (subagents) with searchClear queued behind it.
      const subagentsOutcome = requestOutcome(client, {
        type: 'request',
        operation: 'subagents',
        request: { agent: 'claude', parentFilePath: '/sessions/parent.jsonl' }
      })
      await vi.advanceTimersByTimeAsync(0)
      const subagentsMsg = findLastRequest(child, 'subagents')
      expect(subagentsMsg).toBeDefined()

      const queuedClearOutcome = requestOutcome(client, {
        type: 'request',
        operation: 'searchClear'
      })
      child.emit('message', { type: 'searchState', idle: true, status: s4, epoch })

      let resolvedBehindQueue = false
      const behindQueuedClear = client.request<AiVaultSearchStatus>({
        type: 'request',
        operation: 'searchStatus'
      })
      behindQueuedClear.then(
        () => {
          resolvedBehindQueue = true
        },
        () => undefined
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(resolvedBehindQueue).toBe(false)

      // Finish active subagents and queued searchClear (error without idle:false); status must hit child.
      child.emit('message', {
        type: 'result',
        id: subagentsMsg.id,
        operation: 'subagents',
        value: { subagents: [] }
      })
      await expect(subagentsOutcome).resolves.toBe('resolved')
      await vi.advanceTimersByTimeAsync(0)
      const queuedClearMsg = findLastRequest(child, 'searchClear')
      emitError(child, queuedClearMsg.id, 'queued clear failed')
      await expect(queuedClearOutcome).resolves.toBe('queued clear failed')
      await vi.advanceTimersByTimeAsync(0)
      expect(searchStatusRequests(child)).toHaveLength(3)
      child.emit('message', {
        type: 'result',
        id: searchStatusRequests(child)[2]!.id,
        operation: 'searchStatus',
        value: s4
      })
      await expect(behindQueuedClear).resolves.toEqual(s4)

      const s5 = settledSearchStatus(5)
      child.emit('message', { type: 'searchState', idle: true, status: s5, epoch })
      await vi.advanceTimersByTimeAsync(299_999)
      expect(child.sent).not.toContainEqual({ type: 'shutdown' })
      await vi.advanceTimersByTimeAsync(1)
      expect(child.sent).toContainEqual({ type: 'shutdown' })
    } finally {
      client.dispose()
    }
  })

  it('retires after idle searchState even when a pending search mutation aborts, errors, or fails without idle:false', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const runScenario = async (
      name:
        | 'abort-result'
        | 'error-after-idle'
        | 'clear-fail-no-idle-false'
        | 'clear-ok-active'
        | 'clear-ok-no-idle-false'
        | 'reconcile-idle-then-active'
        | 'reconcile-concurrent-cache'
    ): Promise<void> => {
      const children: FakeChild[] = []
      const client = startClient(children, {
        sessionSearch: searchInit(true),
        idleTimeoutMs: 300_000
      })
      try {
        const wake = await sendSlowRequest(client, children, TITLES)
        const child = children[0]!
        const epoch = readInitEpoch(child)
        emitResult(child, wake.id, 'titles', { titles: [] })
        await expect(wake.outcome).resolves.toBe('resolved')

        const isClear =
          name === 'clear-fail-no-idle-false' ||
          name === 'clear-ok-active' ||
          name === 'clear-ok-no-idle-false'
        const op = isClear ? 'searchClear' : 'searchReconcile'
        const controller = name === 'abort-result' ? new AbortController() : undefined
        const outcome = requestOutcome(
          client,
          { type: 'request', operation: op },
          controller?.signal
        )
        const cacheOutcome =
          name === 'reconcile-concurrent-cache' ? requestOutcome(client, TITLES) : null
        await vi.advanceTimersByTimeAsync(0)
        const msg = findLastRequest(child, op)
        const s1 = settledSearchStatus(1)
        emitSearchState(child, true, s1, epoch)

        if (name === 'abort-result') {
          controller!.abort()
          await expect(outcome).resolves.toMatch(/cancel/i)
          emitResult(child, msg.id, op, null)
          // Follow with an unrelated interactive result so a leaked pendingReconcileSettled would be flushed.
          const followUp = requestOutcome(client, {
            type: 'request',
            operation: 'subagents',
            request: { agent: 'claude', parentFilePath: '/sessions/parent.jsonl' }
          })
          await vi.advanceTimersByTimeAsync(0)
          emitResult(child, findLastRequest(child, 'subagents').id, 'subagents', { subagents: [] })
          await expect(followUp).resolves.toBe('resolved')
        } else if (name === 'error-after-idle') {
          emitError(child, msg.id, 'reconcile failed')
          await expect(outcome).resolves.toBe('reconcile failed')
        } else if (name === 'clear-fail-no-idle-false') {
          emitError(child, msg.id, 'clear failed')
          await expect(outcome).resolves.toBe('clear failed')
        } else if (name === 'clear-ok-no-idle-false') {
          emitResult(child, msg.id, op, null)
          await expect(outcome).resolves.toBe('resolved')
        } else if (name === 'reconcile-idle-then-active') {
          emitSearchState(child, false, { ...s1, phase: 'indexing', filesDue: 1 }, epoch)
          emitResult(child, msg.id, op, null)
          await expect(outcome).resolves.toBe('resolved')
        } else if (name === 'reconcile-concurrent-cache') {
          const titlesMsg = findLastRequest(child, 'titles')
          emitResult(child, titlesMsg.id, 'titles', { titles: [] })
          await expect(cacheOutcome).resolves.toBe('resolved')
          emitResult(child, msg.id, op, null)
          await expect(outcome).resolves.toBe('resolved')
        } else {
          emitSearchState(child, false, { ...s1, phase: 'indexing', filesDue: 1 }, epoch)
          emitResult(child, msg.id, op, null)
          await expect(outcome).resolves.toBe('resolved')
        }
        await vi.advanceTimersByTimeAsync(0)

        const expectStatusHitsChild = async (reply: AiVaultSearchStatus): Promise<void> => {
          const check = client.request<AiVaultSearchStatus>({
            type: 'request',
            operation: 'searchStatus'
          })
          check.catch(() => undefined)
          await vi.advanceTimersByTimeAsync(0)
          const sent = searchStatusRequests(child)
          expect(sent).toHaveLength(1)
          emitResult(child, sent[0]!.id, 'searchStatus', reply)
          await expect(check).resolves.toEqual(reply)
        }
        if (name === 'clear-ok-active' || name === 'reconcile-idle-then-active') {
          if (name === 'reconcile-idle-then-active') {
            await expectStatusHitsChild(settledSearchStatus(2))
          }
          await vi.advanceTimersByTimeAsync(300_000)
          expect(child.sent).not.toContainEqual({ type: 'shutdown' })
          emitSearchState(child, true, settledSearchStatus(2), epoch)
        } else if (name === 'reconcile-concurrent-cache') {
          const check = client.request<AiVaultSearchStatus>({
            type: 'request',
            operation: 'searchStatus'
          })
          check.catch(() => undefined)
          await vi.advanceTimersByTimeAsync(0)
          expect(searchStatusRequests(child)).toHaveLength(0)
          await expect(check).resolves.toEqual(s1)
        } else {
          await expectStatusHitsChild(settledSearchStatus(2))
        }
        await emitShutdownCheck(child, 300_000)
      } finally {
        client.dispose()
      }
    }
    await runScenario('abort-result')
    await runScenario('error-after-idle')
    await runScenario('clear-fail-no-idle-false')
    await runScenario('clear-ok-active')
    await runScenario('clear-ok-no-idle-false')
    await runScenario('reconcile-idle-then-active')
    await runScenario('reconcile-concurrent-cache')
  })
})
