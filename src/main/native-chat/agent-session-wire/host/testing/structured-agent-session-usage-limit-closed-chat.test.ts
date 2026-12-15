import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../shared/agent-session/agent-session-wire'
import { applyAgentSessionStatusEvent } from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { botRowLimit } from '../../../../../shared/bots/bot-usage-limit-stop'
import {
  hostUsageLimitStops,
  type UsageLimitStopFeed
} from '../../../../../shared/bots/host-usage-limit-stops'
import { isUsageLimitChatOpen } from '../../recovery/structured-agent-session-usage-limit-disposition'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000
const BEFORE_RESET = NOW + 30 * 60_000
const t = (_key: string, fallback: string) => fallback
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

function createClientFeed(): {
  feed: UsageLimitStopFeed
  apply: (event: AgentSessionStatusEvent) => void
} {
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  const listeners = new Set<(change?: ReadonlySet<string> | null) => void>()
  return {
    feed: {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    },
    apply: (event) => {
      const touched = applyAgentSessionStatusEvent(snapshot, event)
      if (touched.length > 0) {
        const change = new Set(touched)
        listeners.forEach((listener) => listener(change))
      }
    }
  }
}

// A bot's replaced Home Chat is closed, and is loaded again after its close (its queued messages
// move to the new Chat): what that load publishes is what every client's bot row then reads.
it('publishes no usage-limit stop for a closed chat, and its state again once reopened', async () => {
  rig = await createQueuedMessageTestRig({
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  // What a client's bot row reads: the last status the feed sent it for this chat.
  let seen: AgentSessionStatusSummary | undefined
  host.subscribeStatus({
    id: 'bot-row',
    emit: (event) => {
      if (event.type === 'status' && event.session.sessionId === SESSION) {
        seen = event.session
      }
    }
  })
  await host.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  const off = { turnItemId: expect.any(String), resetsAt: RESET, state: 'off' }
  host.collaboratorsForTests().clientDelivery.publishStatus(SESSION)
  await eventually(() => expect(seen?.usageLimitContinue).toEqual(off))

  // As a bot's /new or agent change does: close it, retire its tab, then load it to move its queue.
  await host.close(SESSION, 'evict')
  await host.setSessionTabVisibility(SESSION, false)
  seen = undefined
  await host.conversation(SESSION)
  await vi.waitFor(
    () => {
      expect(seen?.sessionId).toBe(SESSION)
      expect(seen?.usageLimitContinue).toBeUndefined()
    },
    { timeout: 1_000 }
  )

  // Reopening its tab publishes at once: well before the 10 s sweep, with no journal event.
  await host.setSessionTabVisibility(SESSION, true)
  await vi.waitFor(() => expect(seen?.usageLimitContinue).toEqual(off), { timeout: 1_000 })
})

describe('stopped and closed usage-limited sessions clear client stops before reset', () => {
  it.each(['background', 'tabbed'] as const)(
    'stopping a limited %s worker clears its stop before reset and across reconnect while keeping an idle-evicted open chat',
    async (mode) => {
      rig = await createQueuedMessageTestRig({
        usageLimitAutoContinue: {
          isEnabled: () => false,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        }
      })
      const { host, store } = rig
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
      )

      // A second genuinely open chat in a sibling workspace stays blocked until reset.
      const OPEN_SESSION = 'session-open-wait'
      expect(
        await host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId: OPEN_SESSION,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            location: { ...HOST_TEST_LOCATION, workspaceId: 'workspace-open' },
            providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
          })
        )
      ).toMatchObject({ ok: true })
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(OPEN_SESSION)?.child?.phase).toBe('ready')
      )

      const client = createClientFeed()
      const unsubClient = host.subscribeStatus({ id: 'live-client', emit: client.apply })
      const stops = hostUsageLimitStops(client.feed)
      const unsubStops = stops.subscribe(() => {})

      // An offline client learns the initial stops, disconnects before the stop, then reconnects.
      const offline = createClientFeed()
      const offlineStops = hostUsageLimitStops(offline.feed)
      const unsubOfflineStops = offlineStops.subscribe(() => {})

      try {
        if (mode === 'background') {
          await host.setSessionTabVisibility(SESSION, false, undefined, { background: true })
          await host.setSessionTabVisibility(OPEN_SESSION, false, undefined, { background: true })
        } else {
          await host.setSessionTabVisibility(SESSION, true)
          await host.setSessionTabVisibility(OPEN_SESSION, true)
        }
        expect(isUsageLimitChatOpen(store, SESSION)).toBe(true)
        expect(isUsageLimitChatOpen(store, OPEN_SESSION)).toBe(true)

        for (const id of [SESSION, OPEN_SESSION]) {
          const { journal } = await host.conversation(id)
          const fence = store.getRecord(id)!.lease.runtimeFence
          await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
          host.collaboratorsForTests().clientDelivery.publishStatus(id)
        }

        await eventually(() => {
          expect(stops.stopsAt(NOW + 1_000).map((s) => s.sessionId)).toEqual([
            SESSION,
            OPEN_SESSION
          ])
        })
        const unsubOffline = host.subscribeStatus({ id: 'offline-client', emit: offline.apply })
        try {
          expect(offlineStops.stopsAt(NOW + 1_000).map((s) => s.sessionId)).toEqual([
            SESSION,
            OPEN_SESSION
          ])
        } finally {
          unsubOffline()
        }

        // Idle-evict the open chat (handle closes while the chat stays open): it must keep its badge.
        await host.close(OPEN_SESSION, 'evict')
        expect(host.hasSession(OPEN_SESSION)).toBe(false)
        expect(isUsageLimitChatOpen(store, OPEN_SESSION)).toBe(true)

        // Exact closeStructuredAgentSessionChild order (`orchestration worker-stop`):
        // host.close('evict') unloads first, then setSessionTabVisibility(false) retires the chat.
        await host.close(SESSION, 'evict')
        await host.setSessionTabVisibility(SESSION, false)

        expect(host.hasSession(SESSION)).toBe(false)
        expect(isUsageLimitChatOpen(store, SESSION)).toBe(false)

        // Before reset: stopped worker is cleared, while the idle-evicted open chat keeps its badge.
        const remaining = stops.stopsAt(BEFORE_RESET)
        expect(remaining.map((s) => s.sessionId)).toEqual([OPEN_SESSION])
        expect(
          botRowLimit(
            remaining.find((s) => s.sessionId === SESSION),
            null,
            false,
            'home-chat',
            t
          )
        ).toBeNull()
        expect(
          botRowLimit(
            remaining.find((s) => s.sessionId === OPEN_SESSION),
            null,
            false,
            'home-chat',
            t
          )
        ).not.toBeNull()

        // Reconnect snapshots do not restore the stopped worker on either the live or offline client.
        const liveReconnect = host.subscribeStatus({ id: 'live-reconnect', emit: client.apply })
        liveReconnect()
        expect(stops.stopsAt(BEFORE_RESET).map((s) => s.sessionId)).toEqual([OPEN_SESSION])

        const offlineReconnect = host.subscribeStatus({
          id: 'offline-reconnect',
          emit: offline.apply
        })
        offlineReconnect()
        expect(offlineStops.stopsAt(BEFORE_RESET).map((s) => s.sessionId)).toEqual([OPEN_SESSION])
      } finally {
        unsubOfflineStops()
        unsubStops()
        unsubClient()
      }
    }
  )

  it('retrying on another agent after stopping the limited worker does not bring the badge back', async () => {
    rig = await createQueuedMessageTestRig({
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    })
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )

    const client = createClientFeed()
    const unsubClient = host.subscribeStatus({ id: 'live-client', emit: client.apply })
    const stops = hostUsageLimitStops(client.feed)
    const unsubStops = stops.subscribe(() => {})

    try {
      await host.setSessionTabVisibility(SESSION, false, undefined, { background: true })
      const { journal } = await host.conversation(SESSION)
      const fence = store.getRecord(SESSION)!.lease.runtimeFence
      await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
      host.collaboratorsForTests().clientDelivery.publishStatus(SESSION)
      await eventually(() => expect(stops.stopsAt(NOW + 1_000)).toHaveLength(1))

      // Stop the limited worker.
      await host.close(SESSION, 'evict')
      await host.setSessionTabVisibility(SESSION, false)
      expect(stops.stopsAt(BEFORE_RESET)).toEqual([])
      expect(botRowLimit(stops.stopsAt(BEFORE_RESET)[0], null, false, 'home-chat', t)).toBeNull()

      // Retry on another agent (claude) in a sibling workspace; work runs and finishes cleanly.
      const RETRY_SESSION = 'session-retry-claude'
      expect(
        await host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId: RETRY_SESSION,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            location: { ...HOST_TEST_LOCATION, workspaceId: 'workspace-retry' },
            provider: 'claude',
            agent: 'claude',
            providerHandle: { kind: 'claude', sessionId: 'thread-retry-claude', leafUuid: null },
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
          })
        )
      ).toMatchObject({ ok: true })
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(RETRY_SESSION)?.child?.phase).toBe('ready')
      )
      await host.setSessionTabVisibility(RETRY_SESSION, false, undefined, { background: true })
      host.collaboratorsForTests().clientDelivery.publishStatus(RETRY_SESSION)
      await eventually(() =>
        expect(client.feed.getSnapshot().get(RETRY_SESSION)?.agent).toBe('claude')
      )

      // Once the retry settles (busy = false), the old stopped worker's badge does not reappear.
      expect(stops.stopsAt(BEFORE_RESET)).toEqual([])
      expect(botRowLimit(stops.stopsAt(BEFORE_RESET)[0], null, false, 'home-chat', t)).toBeNull()
    } finally {
      unsubStops()
      unsubClient()
    }
  })
})

it('retries an unopened root after the outgoing lease clears without waking healthy chats', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  try {
    await rig.host.close(SESSION, 'user-close')
    const { journal } = await rig.host.conversation(SESSION)
    await rig.store.setSessionTabVisibility(SESSION, true)
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'running' },
      { kind: 'turn', turnId: 'running', state: 'running', startedAt: NOW },
      { fence: 1, turnScope: { kind: 'thread' } }
    )
    const healthy = 'session-healthy'
    const params = hostTestAttachParams(null)
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: { ...params.envelope, sessionId: healthy },
        providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
      })
    )
    await rig.store.setSessionTabVisibility(healthy, true)
    const record = rig.store.getRecord(SESSION)!
    vi.spyOn(rig.store, 'listLeaseHolders')
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ ...record, lease: { ...record.lease, unreconciled: true } }])
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    rig.crashRestartHostProcess()
    expect(await journal.reads.runningTurn()).toBeTruthy()
    await rig.host.conversation(healthy)
    const reads = vi.spyOn(rig.host.collaboratorsForTests().clientDelivery, 'readUsageLimitCut')
    const retry = vi.spyOn(rig.host, 'reconcileRestartLeases')
    await vi.advanceTimersByTimeAsync(10_000)
    await eventually(async () => expect(await journal.reads.runningTurn()).toBeFalsy())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(retry).toHaveBeenCalledTimes(1)
    expect(reads).not.toHaveBeenCalledWith(healthy, true)
    expect(rig.host.collaboratorsForTests().sessions.has(SESSION)).toBe(false)
    expect(rig.dispatch).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
