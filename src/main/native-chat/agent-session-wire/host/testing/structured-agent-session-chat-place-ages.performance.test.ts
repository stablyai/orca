import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { countIo } from '#shared/testing/operation-count.test-support'
import { JournalSqlReaderPool } from '../../../agent-session-journal/journal-sql-reader-pool'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  openStatusStream,
  sentChatPlaces
} from './structured-agent-session-status-stream.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** Every age the stream gave the chat, oldest first. */
const sentAges = (events: readonly AgentSessionStatusEvent[]): number[] =>
  sentChatPlaces(events).flatMap((place) => (place.sessionId === SESSION ? [place.lastUsedAt] : []))

// PR #89146: a chat's age came from two clocks, so readers of one host disagreed on it. Each saved turn
// edge tells desktops its own chat's place from one record read, whatever else is saved, named or read.
it.each([10, 100])(
  'gives a chat one age, its last turn, to old and new readers with %i saved chats all being named',
  async (count) => {
    let now = NOW
    const saved = Array.from({ length: count - 1 }, (_, index) => `chat-saved-${index}`)
    const naming = vi.fn(() => [SESSION, ...saved])
    rig = await createQueuedMessageTestRig({
      now: () => now,
      hostDeps: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed asks only these; no case renames through the host.
        conversationNaming: {
          activeSessionIds: naming,
          failure: () => undefined
        } as unknown as StructuredAgentSessionHostDeps['conversationNaming']
      }
    })
    const { store, host } = rig
    for (const sessionId of saved) {
      await store.reserveOwner({
        sessionId,
        location: store.getConversation(SESSION)!.location,
        provider: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/private-fixture/codex' },
        expectedFence: null,
        spawnToken: `spawn-${sessionId}`,
        claimKeyId: 'key-1',
        handoffOperationId: null,
        probe: { outcome: 'reservation-unused' },
        operation: {
          callerKey: 'seed',
          operationId: hostTestOperationId(),
          fingerprint: sessionId
        },
        now: NOW
      })
    }
    setStructuredAgentSessionHost(host)
    const connected = await openStatusStream('connected', 'runtime')
    expect(sentChatPlaces(connected)).toHaveLength(count)
    const others = await Promise.all(
      ['desktop-2', 'desktop-3', 'desktop-4'].map((id) => openStatusStream(id, 'runtime'))
    )
    const phone = await openStatusStream('phone', 'mobile')
    const freshAge = async () => sentAges(await openStatusStream('fresh', 'runtime')).at(-1)

    now = NOW + 1_000
    const id = await rig.workingSend()
    const turn = (state: 'running' | 'completed') =>
      rig!.providerEvents().appendItem(
        { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 1 },
        {
          kind: 'turn',
          turnId: 'turn-1',
          userItemId: agentJournalSubmissionKey(id),
          state,
          startedAt: NOW + 1_000,
          ...(state === 'completed' ? { outcome: 'success', completedAt: NOW + 9_000 } : {})
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await rig.settleAccepted(id, '1')
    turn('running')
    await eventually(() => expect(sentAges(connected).at(-1)).toBe(NOW + 1_000))
    expect(await freshAge()).toBe(NOW + 1_000)

    const io = countIo()
    io.spy('sql', JournalSqlReaderPool.prototype, 'point', 'database', 'domainHistoryFrame')
    const one = vi.spyOn(store, 'getConversation')
    const all = vi.spyOn(store, 'listConversations')
    let before = io.read()
    const save = store.updateRecord
    store.updateRecord = (sessionId, command, check) =>
      save(sessionId, command, check).then((result) => {
        before = io.read()
        for (const spy of [one, all, naming]) {
          spy.mockClear()
        }
        return result
      })
    try {
      const told: unknown[] = []
      for (const events of [connected, ...others, phone]) {
        events.length = 0
        events.push = (event) => {
          if (event.type !== 'status') {
            const [records, lists, names] = [one, all, naming].map((spy) => spy.mock.calls.length)
            told.push({ event, ...io.delta(before), records, lists, names })
          }
          return Array.prototype.push.call(events, event)
        }
      }
      turn('completed')
      await eventually(() => expect(sentAges(connected)).toEqual([NOW + 9_000]))
      await io.settled(() => host.flushAllStreamedEvents())
      // The four desktops share one record read; the phone, names and other chats are left alone.
      const { workspaceId } = store.getConversation(SESSION)!.location
      const event = { type: 'place', sessionId: SESSION, workspaceId, lastUsedAt: NOW + 9_000 }
      const cost = { event, fs: 0, rpc: 0, sql: 0, records: 1, lists: 0, names: 0 }
      expect(told).toEqual([cost, cost, cost, cost])
    } finally {
      io.restore()
    }

    // Neither a rename, a metadata write nor a close is use.
    now = NOW + 20_000
    connected.length = 0
    await store.setConversationName(SESSION, 'Renamed')
    host.publishConversationName(SESSION)
    await host.close(SESSION, 'user-close')
    expect(new Set(sentAges(connected))).toEqual(new Set([NOW + 9_000]))
    expect(await freshAge()).toBe(NOW + 9_000)
  }
)
