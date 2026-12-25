import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createStructuredAgentSessionEventCoalescer,
  STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-coalescer'
import {
  createNativeChatReplyRevealTracker,
  trackNativeChatReplyRows
} from '../../../../../../../shared/native-chat/transcript/row-content/native-chat-reply-reveals'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '@/store/types'
import { documentHeldDrawnCount } from './document-viewer-visibility'
import { getStructuredAgentSessionReadOwner } from './structured-agent-session-read-owner'
import { createReadOwner } from './structured-agent-session-read-owner-create'
import { resetStructuredAgentSessionReadOwnersForTests } from './structured-agent-session-read-owner-registry'
import type { startStructuredAgentSessionReadTransport } from './structured-agent-session-read-transport'
import {
  clearStructuredAgentSessionPendingSends,
  findStructuredAgentSessionPendingSend,
  publishStructuredAgentSessionSends,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  beginSend,
  stopStructuredAgentSessionPendingSend
} from '../delivery/structured-agent-session-send-runtime'

type TransportOptions = Parameters<typeof startStructuredAgentSessionReadTransport>[0]

type MockTransportHandle = TransportOptions & {
  pushCoalesced: (
    event: AgentSessionSubscribeEvent,
    options?: { opensSubscription?: boolean }
  ) => void
}

const transportMock = vi.hoisted((): { current: MockTransportHandle | null } => ({
  current: null
}))
const dockRpc = vi.hoisted(
  (): {
    calls: number
    unsubscribes: number
    params: unknown
    onEvent: ((value: unknown) => void) | null
  } => ({
    calls: 0,
    unsubscribes: 0,
    params: null,
    onEvent: null
  })
)

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    method: string,
    params: unknown,
    handlers: { onEvent: (value: unknown) => void }
  ) => {
    if (method === 'orchestration.workerDockSubscribe') {
      dockRpc.calls++
      dockRpc.params = params
      dockRpc.onEvent = handlers.onEvent
      return {
        unsubscribe: () => {
          dockRpc.unsubscribes++
        }
      }
    }
    return { unsubscribe: () => {} }
  }
}))

vi.mock('./structured-agent-session-read-transport', () => ({
  startStructuredAgentSessionReadTransport: (options: TransportOptions) => {
    const coalescer = createStructuredAgentSessionEventCoalescer(options.applyEvent)
    const handle: MockTransportHandle = {
      ...options,
      pushCoalesced: (event, eventOptions) => {
        if (eventOptions?.opensSubscription) {
          coalescer.flush()
          options.applyEvent(event, { opensSubscription: true })
          return
        }
        coalescer.push(event)
      }
    }
    transportMock.current = handle
    return {
      flush: () => coalescer.flush(),
      dispose: () => {
        coalescer.dispose()
        if (transportMock.current === handle) {
          transportMock.current = null
        }
      },
      captureHistoryReadGuard: () => () => false
    }
  }
}))

const TARGET: RuntimeClientTarget = { kind: 'local' }
const EFFECTS = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
  getState: () => ({ settings: {} }) as AppState,
  subscribeRetryNow: () => () => {},
  showsReplyText: true
}

function textItem(sequence: number, text: string): AgentJournalRenderItem {
  return {
    itemId: `item-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence * 1000,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    }
  }
}

function batchEvent(
  sessionId: string,
  sequence: number,
  text: string,
  extra?: Partial<Extract<AgentSessionSubscribeEvent, { type: 'batch' }>>
): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> {
  return {
    type: 'batch',
    sessionId,
    batch: {
      cursor: { epoch: 'epoch-1', sequence },
      items: [textItem(sequence, text)],
      removedItemIds: [],
      submissions: []
    },
    ...extra
  }
}

function snapshotEvent(
  sessionId: string,
  sequence: number,
  text: string
): Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> {
  const cursor = { epoch: 'epoch-1', sequence }
  return {
    type: 'snapshot',
    sessionId,
    fence: 1,
    page: {
      sessionId,
      epoch: 'epoch-1',
      fence: 1,
      direction: 'tail',
      items: [textItem(sequence, text)],
      removedItemIds: [],
      submissions: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false
    }
  }
}

function warmOwner(sessionId: string) {
  const owner = createReadOwner(`local:${sessionId}`, sessionId, TARGET)
  const stopCold = owner.activate(EFFECTS)
  // Cold open: initial snapshot lands immediately (not staged).
  transportMock.current!.applyEvent(snapshotEvent(sessionId, 1, 'initial'))
  stopCold()
  return owner
}

describe('warm read owner catch-up staging', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    transportMock.current = null
    dockRpc.calls = 0
    dockRpc.unsubscribes = 0
    dockRpc.params = null
    dockRpc.onEvent = null
  })

  afterEach(() => {
    resetStructuredAgentSessionReadOwnersForTests()
    vi.useRealTimers()
  })

  it('holds warm catch-up frames and publishes once after the coalesce window with held-drawn bumped', () => {
    const sessionId = 'stage-single-commit'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)
    const heldBefore = documentHeldDrawnCount(sessionId)

    const stopWarm = owner.activate(EFFECTS)
    expect(owner.getSnapshot().state.items).toHaveLength(1)
    expect(owner.getSnapshot().current).toBe(false)

    // Older-host hasNewer batch updates working cursor without emitting.
    transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'missed-1', { hasNewer: true }))
    expect(listener).not.toHaveBeenCalled()
    expect(owner.getSnapshot().state.items).toHaveLength(1)
    expect(transportMock.current!.getCursor()).toEqual({ epoch: 'epoch-1', sequence: 2 })

    // First current frame starts the 48 ms coalesce window without emitting yet.
    transportMock.current!.applyEvent(batchEvent(sessionId, 3, 'missed-2'))
    expect(listener).not.toHaveBeenCalled()
    expect(owner.getSnapshot().state.items).toHaveLength(1)

    // Follow-up frame within the 48 ms window folds into the same staged commit without resetting the timer.
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS - 10)
    transportMock.current!.applyEvent(batchEvent(sessionId, 4, 'follow-up', { working: true }))
    expect(listener).not.toHaveBeenCalled()

    // Window completes: listeners fire once with all combined updates and held-drawn bumped.
    vi.advanceTimersByTime(10)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().current).toBe(true)
    expect(owner.getSnapshot().state.working).toBe(true)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2, 3, 4])
    expect(documentHeldDrawnCount(sessionId)).toBe(heldBefore + 1)
    expect(vi.getTimerCount()).toBe(0)

    stopWarm()
    unsubscribe()
  })

  it('releases immediately on local trackSend and admit without holding user messages', async () => {
    const sessionId = 'stage-local-send'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)

    const stop1 = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'missed-before-send'))
    expect(listener).not.toHaveBeenCalled()

    const send = owner.trackSend('send-1')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)
    send.settle(false)
    stop1()

    listener.mockClear()
    const stop2 = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(batchEvent(sessionId, 3, 'missed-before-admit'))
    expect(listener).not.toHaveBeenCalled()

    await owner.admit(
      'send',
      () => true,
      () => {}
    )
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2, 3])
    expect(vi.getTimerCount()).toBe(0)

    stop2()
    unsubscribe()
  })

  it('releases on the 1 s cap, stop, and dispose with zero leftover timers', () => {
    const sessionId = 'stage-cap-stop-dispose'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)

    // 1 s cap releases partial catch-up if no current frame arrives.
    const stopCap = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'partial', { hasNewer: true }))
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(999)
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)
    stopCap()

    // Stop clears the staging timer cleanly.
    listener.mockClear()
    const stopEarly = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(sessionId, 3, 'stopped-mid-stage', { hasNewer: true })
    )
    expect(vi.getTimerCount()).toBe(1)
    stopEarly()
    expect(vi.getTimerCount()).toBe(0)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2, 3])

    // Dispose clears the staging timer cleanly without emitting.
    listener.mockClear()
    owner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(sessionId, 4, 'disposed-mid-stage', { hasNewer: true })
    )
    expect(vi.getTimerCount()).toBe(1)
    owner.dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(listener).not.toHaveBeenCalled()

    unsubscribe()
  })

  it('flushes coalesced live-tail streaming rows into the single catch-up commit so they snap without pacing', () => {
    const sessionId = 'stage-flush-coalesced-live-tail'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)
    const tracker = createNativeChatReplyRevealTracker()
    const initialIds = owner.getSnapshot().state.items.map((item) => item.itemId)
    trackNativeChatReplyRows(
      tracker,
      initialIds,
      new Set(initialIds),
      documentHeldDrawnCount(sessionId)
    )

    const stopWarm = owner.activate(EFFECTS)
    // T0: opening frame bypasses coalescing (opensSubscription: true) and arms the 48 ms stage timer.
    transportMock.current!.pushCoalesced(
      {
        type: 'batch',
        sessionId,
        batch: {
          cursor: { epoch: 'epoch-1', sequence: 1 },
          items: [],
          removedItemIds: [],
          submissions: []
        }
      },
      { opensSubscription: true }
    )
    expect(listener).not.toHaveBeenCalled()

    // T0 + 5 ms: host sends assistant-only live-tail batch, held by the coalescer's own 48 ms timer.
    vi.advanceTimersByTime(5)
    transportMock.current!.pushCoalesced(batchEvent(sessionId, 2, 'streaming reply backlog'))
    expect(listener).not.toHaveBeenCalled()

    // T0 + 48 ms: stageTimer fires and must flush the coalescer into the same single commit.
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS - 5)
    expect(listener).toHaveBeenCalledTimes(1)
    const idsAfterRelease = owner.getSnapshot().state.items.map((item) => item.itemId)
    expect(idsAfterRelease).toEqual(['item-1', 'item-2'])
    const reveals = trackNativeChatReplyRows(
      tracker,
      idsAfterRelease,
      new Set(idsAfterRelease),
      documentHeldDrawnCount(sessionId)
    )
    expect(reveals.begun.has('item-2')).toBe(false)

    // No delayed second commit when the coalescer's original 48 ms window would have elapsed.
    vi.advanceTimersByTime(100)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    stopWarm()
    unsubscribe()
  })

  it('caps staging strictly at 1 s even when the first current frame arrives near the deadline', () => {
    const sessionId = 'stage-strict-cap'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)

    const stopWarm = owner.activate(EFFECTS)
    vi.advanceTimersByTime(990)
    transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'late-current'))
    expect(listener).not.toHaveBeenCalled()

    vi.advanceTimersByTime(9)
    expect(listener).not.toHaveBeenCalled()

    // Must release at t=1000 ms (remaining 10 ms), not t=1038 ms.
    vi.advanceTimersByTime(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)

    stopWarm()
    unsubscribe()
  })

  it('releases staging before beginSend captures afterSequence so sends anchor after staged rows', () => {
    const sessionId = 'stage-send-anchor'
    const owner = getStructuredAgentSessionReadOwner(sessionId, TARGET)
    const stopCold = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(snapshotEvent(sessionId, 1, 'initial'))
    stopCold()

    const stopWarm = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(batchEvent(sessionId, 10, 'missed-row'))
    expect(owner.getSnapshot().state.cursor?.sequence).toBe(1)

    const entry: StructuredAgentSessionPendingSend = {
      clientMessageId: 'send-anchor-1',
      sessionId,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      previewUris: [],
      queuedAt: Date.now(),
      phase: 'sending',
      issued: false
    }
    publishStructuredAgentSessionSends(sessionId, { entries: [entry] })
    try {
      beginSend(entry, TARGET)
      expect(
        findStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)?.afterSequence
      ).toBe(10)
    } finally {
      stopStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)
      clearStructuredAgentSessionPendingSends(sessionId)
      stopWarm()
    }
  })

  it('holds staged catch-up until an open worker dock answers, bounded by the 1 s cap and local send', async () => {
    const dockSnapshot = {
      revision: 1,
      expired: false,
      currentOnly: true,
      identities: [
        {
          id: 'worker-1',
          dispatchId: 'dispatch-1',
          state: 'running',
          changedAt: null,
          ownerActionsAvailable: true,
          settlement: null,
          hasModel: false
        }
      ],
      rows: [],
      anchor: null
    }
    const openDock = (revision: string) => ({
      backgroundTasks: { state: 'monitoring' as const, workerDock: { revision, open: true } }
    })

    // No worker dock: zero dock subscriptions and normal 48 ms release.
    const idleSession = 'stage-dock-idle-1'
    const idleOwner = warmOwner(idleSession)
    const idleListener = vi.fn()
    const unsubIdle = idleOwner.subscribe(idleListener)
    const stopIdle = idleOwner.activate(EFFECTS)
    transportMock.current!.applyEvent(batchEvent(idleSession, 2, 'no-worker'))
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS)
    expect(dockRpc.calls).toBe(0)
    expect(idleListener).toHaveBeenCalledTimes(1)
    stopIdle()
    unsubIdle()

    // Unsettled dock answer holds current frame past 300 ms; settling publishes once after coalesce.
    const waitSession = 'stage-dock-wait-1'
    const waitOwner = warmOwner(waitSession)
    const waitListener = vi.fn()
    const unsubWait = waitOwner.subscribe(waitListener)
    const stopWait = waitOwner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(waitSession, 2, 'started-worker', openDock('wait-epoch:1'))
    )
    expect(dockRpc.calls).toBe(1)
    expect(dockRpc.params).toMatchObject({ includeRows: false, currentOnly: true })
    vi.advanceTimersByTime(300)
    expect(waitListener).not.toHaveBeenCalled()
    expect(waitOwner.getSnapshot().state.items).toHaveLength(1)

    dockRpc.onEvent!(dockSnapshot)
    await Promise.resolve()
    expect(waitListener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS)
    expect(waitListener).toHaveBeenCalledTimes(1)
    expect(waitOwner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(waitOwner.getSnapshot().state.backgroundTasks?.workerDock?.open).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    stopWait()
    await Promise.resolve()
    unsubWait()

    // 1 s cap publishes once without a dock answer, and a late answer causes no second publish.
    const capSession = 'stage-dock-cap-1'
    const capOwner = warmOwner(capSession)
    const capListener = vi.fn()
    const unsubCap = capOwner.subscribe(capListener)
    const stopCap = capOwner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(capSession, 2, 'slow-dock', openDock('cap-epoch:1'))
    )
    vi.advanceTimersByTime(999)
    expect(capListener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(capListener).toHaveBeenCalledTimes(1)
    expect(capOwner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)
    dockRpc.onEvent!(dockSnapshot)
    await Promise.resolve()
    expect(capListener).toHaveBeenCalledTimes(1)
    stopCap()
    await Promise.resolve()
    unsubCap()

    // Local send releases immediately even while the dock answer is still unsettled.
    const sendSession = 'stage-dock-send-1'
    const sendOwner = warmOwner(sendSession)
    const sendListener = vi.fn()
    const unsubSend = sendOwner.subscribe(sendListener)
    const stopSend = sendOwner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(sendSession, 2, 'send-while-waiting', openDock('send-epoch:1'))
    )
    vi.advanceTimersByTime(200)
    expect(sendListener).not.toHaveBeenCalled()
    const send = sendOwner.trackSend('send-dock-1')
    expect(sendListener).toHaveBeenCalledTimes(1)
    expect(sendOwner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2])
    expect(vi.getTimerCount()).toBe(0)
    send.settle(false)
    stopSend()
    await Promise.resolve()
    unsubSend()
  })

  it('holds revisit catch-up until the fresh worker dock subscription answers even with a cached snapshot', async () => {
    const emptyDockSnapshot = {
      revision: 1,
      expired: false,
      currentOnly: true,
      identities: [],
      rows: [],
      anchor: null
    }
    const activeDockSnapshot = {
      revision: 2,
      expired: false,
      currentOnly: true,
      identities: [
        {
          id: 'worker-revisit-1',
          dispatchId: 'dispatch-revisit-1',
          state: 'running',
          changedAt: null,
          ownerActionsAvailable: true,
          settlement: null,
          hasModel: false
        }
      ],
      rows: [],
      anchor: null
    }
    const openDock = (revision: string) => ({
      backgroundTasks: { state: 'monitoring' as const, workerDock: { revision, open: true } }
    })

    const sessionId = 'stage-dock-revisit-1'
    const owner = warmOwner(sessionId)
    const listener = vi.fn()
    const unsubscribe = owner.subscribe(listener)

    // First visit: feed caches an empty snapshot after the worker finishes, then tears down on leave.
    const stopFirst = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(sessionId, 2, 'first-visit', openDock('revisit-epoch:1'))
    )
    expect(dockRpc.calls).toBe(1)
    dockRpc.onEvent!(emptyDockSnapshot)
    await Promise.resolve()
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS)
    expect(listener).toHaveBeenCalledTimes(1)
    stopFirst()
    await Promise.resolve()
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(1)

    // Revisit on the same host epoch after new work starts while away: must wait for the new answer.
    listener.mockClear()
    const stopRevisit = owner.activate(EFFECTS)
    transportMock.current!.applyEvent(
      batchEvent(sessionId, 3, 'work-while-away', openDock('revisit-epoch:2'))
    )
    expect(dockRpc.calls).toBe(2)
    vi.advanceTimersByTime(300)
    expect(listener).not.toHaveBeenCalled()
    expect(owner.getSnapshot().state.items).toHaveLength(2)

    dockRpc.onEvent!(activeDockSnapshot)
    await Promise.resolve()
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(owner.getSnapshot().state.items.map((item) => item.sequence)).toEqual([1, 2, 3])
    expect(vi.getTimerCount()).toBe(0)

    stopRevisit()
    await Promise.resolve()
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(2)
    unsubscribe()
  })

  it('releases the warm worker dock subscription when the transcript leaves while a non-transcript reader stays active', async () => {
    const openDock = (revision: string) => ({
      backgroundTasks: { state: 'monitoring' as const, workerDock: { revision, open: true } }
    })

    const sessionId = 'stage-dock-reader-leave-1'
    const owner = warmOwner(sessionId)
    const stopNonTranscript = owner.activate({ ...EFFECTS, showsReplyText: false })
    const stopTranscript = owner.activate(EFFECTS)

    transportMock.current!.applyEvent(
      batchEvent(sessionId, 2, 'dock-open', openDock('reader-epoch:1'))
    )
    expect(dockRpc.calls).toBe(1)
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(0)

    // Transcript leaves while non-transcript reader keeps the transport alive: no event needed to unsubscribe.
    stopTranscript()
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(1)

    // Re-entering with a transcript reader re-warms, and leaving again unsubscribes.
    const stopTranscriptAgain = owner.activate(EFFECTS)
    expect(dockRpc.calls).toBe(2)
    await Promise.resolve()
    stopTranscriptAgain()
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(2)

    stopNonTranscript()
    await Promise.resolve()
    expect(dockRpc.unsubscribes).toBe(dockRpc.calls)
  })

  it('keeps every other listener and later frame when one listener throws as the hold ends', () => {
    const sessionId = 'stage-throwing-listener'
    const chatText = 'private chat text\n    at quoted (/private/notes.txt:1:2)'
    const recordBreadcrumb = vi.fn()
    vi.stubGlobal('window', { api: { crashReports: { recordBreadcrumb } } })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const owner = warmOwner(sessionId)
      const fail = (): void => {
        const error = new TypeError(chatText)
        const installed = 'file:///C:/Users/Ann (Work)/app/index.js:1:2'
        error.stack = `TypeError: ${chatText}\n    at draw (${installed})\n    at ${installed}`
        throw error
      }
      owner.subscribe(fail)
      owner.subscribeCommandsChanged(fail)
      const drawn: number[] = []
      owner.subscribe(() => drawn.push(owner.getSnapshot().state.items.length))
      const commandsChanged = vi.fn()
      owner.subscribeCommandsChanged(commandsChanged)

      const stopWarm = owner.activate(EFFECTS)
      transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'missed', { working: true }))
      transportMock.current!.pushCoalesced(
        batchEvent(sessionId, 3, 'missed too', { commandsChanged: true })
      )
      vi.advanceTimersByTime(2_000)
      expect(drawn.at(-1)).toBe(3)
      expect(commandsChanged).toHaveBeenCalled()

      transportMock.current!.pushCoalesced(
        batchEvent(sessionId, 4, 'the reply', { working: false })
      )
      vi.advanceTimersByTime(2_000)
      expect(drawn.at(-1)).toBe(4)
      expect(owner.getSnapshot().state.working).toBe(false)

      expect(recordBreadcrumb).toHaveBeenCalledWith({
        name: 'chat_read_listener_error',
        data: expect.objectContaining({ listener: 'commands', errorName: 'TypeError' })
      })
      const reported = JSON.stringify([recordBreadcrumb.mock.calls, consoleError.mock.calls])
      expect(reported).toContain('at draw (index.js:1:2) | at index.js:1:2')
      expect(reported).not.toContain('Ann')
      expect(reported).not.toContain('private')
      stopWarm()
    } finally {
      consoleError.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('ends the hold when a held frame cannot be read', () => {
    const sessionId = 'stage-unreadable-frame'
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const owner = warmOwner(sessionId)
      const stopWarm = owner.activate(EFFECTS)
      transportMock.current!.applyEvent(batchEvent(sessionId, 2, 'missed', { working: true }))
      const unreadable = batchEvent(sessionId, 3, 'unreadable')
      Object.defineProperty(unreadable.batch, 'cursor', {
        get: () => {
          throw new TypeError('unreadable frame')
        }
      })
      transportMock.current!.pushCoalesced(unreadable)
      vi.advanceTimersByTime(2_000)
      expect(owner.getSnapshot().state.items.map((item) => item.itemId)).toEqual([
        'item-1',
        'item-2'
      ])

      transportMock.current!.applyEvent(batchEvent(sessionId, 4, 'the reply', { working: false }))
      expect(owner.getSnapshot().state.items.at(-1)?.itemId).toBe('item-4')
      expect(owner.getSnapshot().state.working).toBe(false)
      stopWarm()
    } finally {
      consoleError.mockRestore()
    }
  })
})
