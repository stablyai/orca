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
} from '../../../../../shared/bots/hosts/host-usage-limit-stops'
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
const AUTO_CONTINUE_OFF = {
  isEnabled: () => false,
  isWorkspaceAsleep: () => false,
  subscribe: () => () => {}
}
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
  rig = await createQueuedMessageTestRig({ usageLimitAutoContinue: AUTO_CONTINUE_OFF })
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

/** Loads SESSION and `extraIds` with usage-limited turns, seen by a live and an offline client. */
async function seedLimitedFeeds(mode: 'tabbed' | 'background', extraIds: readonly string[]) {
  rig = await createQueuedMessageTestRig({ usageLimitAutoContinue: AUTO_CONTINUE_OFF })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  for (const id of extraIds) {
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId: id,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          location: { ...HOST_TEST_LOCATION, workspaceId: `workspace-${id}` },
          providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
        })
      )
    ).toMatchObject({ ok: true })
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
  }
  const ids = [SESSION, ...extraIds]
  const client = createClientFeed()
  const unsubClient = host.subscribeStatus({ id: 'live-client', emit: client.apply })
  const stops = hostUsageLimitStops(client.feed)
  const unsubStops = stops.subscribe(() => {})
  const offline = createClientFeed()
  const offlineStops = hostUsageLimitStops(offline.feed)
  const unsubOfflineStops = offlineStops.subscribe(() => {})
  const stopIds = (feed: typeof stops) => feed.stopsAt(BEFORE_RESET).map((s) => s.sessionId)
  const reconnect = (id: string, target: typeof client) =>
    host.subscribeStatus({ id, emit: target.apply })()
  const dispose = () => {
    unsubOfflineStops()
    unsubStops()
    unsubClient()
  }
  try {
    for (const id of ids) {
      await (mode === 'background'
        ? host.setSessionTabVisibility(id, false, undefined, { background: true })
        : host.setSessionTabVisibility(id, true))
      expect(isUsageLimitChatOpen(store, id)).toBe(true)
      const { journal } = await host.conversation(id)
      const fence = store.getRecord(id)!.lease.runtimeFence
      await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
      host.collaboratorsForTests().clientDelivery.publishStatus(id)
    }
    await eventually(() => expect(stopIds(stops)).toEqual(ids))
    // The offline client learns the initial stops, then is away for every close that follows.
    reconnect('offline-client', offline)
    expect(stopIds(offlineStops)).toEqual(ids)
    return { host, store, client, stops, offline, offlineStops, stopIds, reconnect, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

const CLOSE_ORDERS = [
  // closeStructuredAgentSessionChild (`orchestration worker-stop`): unload, then retire the chat.
  [
    'evict then retire',
    async (host: QueuedMessageTestRig['host'], id: string) => {
      await host.close(id, 'evict')
      await host.setSessionTabVisibility(id, false)
    }
  ],
  // agentSession.close / closeCapturedStructuredSession: retire the loaded chat, then close it.
  [
    'retire then close',
    async (host: QueuedMessageTestRig['host'], id: string) => {
      await host.setSessionTabVisibility(id, false)
      await host.close(id, 'user-close')
    }
  ]
] as const

describe('stopped and closed usage-limited sessions clear client stops before reset', () => {
  it.each(
    (['background', 'tabbed'] as const).flatMap((mode) =>
      CLOSE_ORDERS.map(([order, closeChat]) => ({ mode, order, closeChat }))
    )
  )(
    "closing a limited $mode chat ($order) clears its stop but not an idle-evicted chat's",
    async ({ mode, closeChat }) => {
      const OPEN_SESSION = 'session-open-wait'
      const ctx = await seedLimitedFeeds(mode, [OPEN_SESSION])
      try {
        // Idle eviction closes the handle while the chat stays open: it keeps its badge.
        await ctx.host.close(OPEN_SESSION, 'evict')
        expect(ctx.host.hasSession(OPEN_SESSION)).toBe(false)
        expect(isUsageLimitChatOpen(ctx.store, OPEN_SESSION)).toBe(true)

        await closeChat(ctx.host, SESSION)
        expect(ctx.host.hasSession(SESSION)).toBe(false)
        expect(isUsageLimitChatOpen(ctx.store, SESSION)).toBe(false)

        const remaining = ctx.stops.stopsAt(BEFORE_RESET)
        expect(remaining.map((s) => s.sessionId)).toEqual([OPEN_SESSION])
        expect(
          botRowLimit(remaining[0], null, false, { chatSessionId: 'home-chat' }, t)
        ).not.toBeNull()
        ctx.reconnect('live-reconnect', ctx.client)
        expect(ctx.stopIds(ctx.stops)).toEqual([OPEN_SESSION])
        ctx.reconnect('offline-reconnect', ctx.offline)
        expect(ctx.stopIds(ctx.offlineStops)).toEqual([OPEN_SESSION])

        // Reopening the closed chat restores its stop for live and reconnecting clients.
        await ctx.host.setSessionTabVisibility(SESSION, true)
        await ctx.host.conversation(SESSION)
        const both = [SESSION, OPEN_SESSION].sort()
        await eventually(() => expect(ctx.stopIds(ctx.stops).sort()).toEqual(both))
        ctx.reconnect('reopened-reconnect', ctx.offline)
        expect(ctx.stopIds(ctx.offlineStops).sort()).toEqual(both)
      } finally {
        ctx.dispose()
      }
    }
  )

  it("retrying on another agent does not bring a stopped worker's badge back", async () => {
    rig = await createQueuedMessageTestRig({ usageLimitAutoContinue: AUTO_CONTINUE_OFF })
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
      expect(
        botRowLimit(stops.stopsAt(BEFORE_RESET)[0], null, false, { chatSessionId: 'home-chat' }, t)
      ).toBeNull()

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
      expect(
        botRowLimit(stops.stopsAt(BEFORE_RESET)[0], null, false, { chatSessionId: 'home-chat' }, t)
      ).toBeNull()
    } finally {
      unsubStops()
      unsubClient()
    }
  })

  it('a chat retired before eviction stays cleared on reconnect, unlike one reopened to background', async () => {
    const ctx = await seedLimitedFeeds('background', [])
    try {
      // closeSupersededLook / deferred closeReplacedBotChat: retire while loaded, evict later.
      await ctx.host.setSessionTabVisibility(SESSION, false)
      await eventually(() => expect(ctx.stopIds(ctx.stops)).toEqual([]))
      await ctx.host.close(SESSION, 'evict')
      ctx.reconnect('offline-reconnect', ctx.offline)
      expect(ctx.stopIds(ctx.offlineStops)).toEqual([])

      // Reopened, moved to background and idle-evicted, it keeps its stop instead of replaying
      // the stale removal tombstone.
      await ctx.host.setSessionTabVisibility(SESSION, true)
      await ctx.host.conversation(SESSION)
      await eventually(() => expect(ctx.stopIds(ctx.stops)).toEqual([SESSION]))
      await ctx.host.setSessionTabVisibility(SESSION, false, undefined, { background: true })
      await ctx.host.close(SESSION, 'evict')
      expect(isUsageLimitChatOpen(ctx.store, SESSION)).toBe(true)
      ctx.reconnect('bg-reconnect', ctx.client)
      expect(ctx.stopIds(ctx.stops)).toEqual([SESSION])
    } finally {
      ctx.dispose()
    }
  })
})
