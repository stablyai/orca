import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { countIo } from '#shared/testing/operation-count.test-support'
import { JournalSqlReaderPool } from '../../../agent-session-journal/journal-sql-reader-pool'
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
import { openStatusStream } from './structured-agent-session-status-stream.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

/** Every age the naming frames gave the chat, oldest first. */
const sentAges = (events: readonly AgentSessionStatusEvent[]): number[] =>
  events.flatMap((event) => {
    const at =
      event.type === 'snapshot'
        ? (event.conversationNames?.findIndex(({ sessionId }) => sessionId === SESSION) ?? -1)
        : -1
    return event.type === 'snapshot' && event.chatPlaces && at >= 0
      ? [event.chatPlaces.positions[at * 2 + 1]!]
      : []
  })

const sentNotes = (events: readonly AgentSessionStatusEvent[]): number =>
  events.reduce(
    (sum, event) => sum + (event.type === 'snapshot' ? (event.conversationNames?.length ?? 0) : 0),
    0
  )

// PR #89146: a chat's age came from two clocks, so readers of one host disagreed on it. Each saved turn
// edge sends one note of its own chat; every other status change sends none and reads nothing for it.
it.each([10, 100])(
  'gives a chat one age, its last turn, to old and new readers with %i saved chats',
  async (count) => {
    let now = NOW
    rig = await createQueuedMessageTestRig({ now: () => now })
    const { store, host } = rig
    for (let index = 1; index < count; index++) {
      await store.reserveOwner({
        sessionId: `chat-saved-${index}`,
        location: store.getConversation(SESSION)!.location,
        provider: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/private-fixture/codex' },
        expectedFence: null,
        spawnToken: `spawn-chat-${index}`,
        claimKeyId: 'key-1',
        handoffOperationId: null,
        probe: { outcome: 'reservation-unused' },
        operation: {
          callerKey: 'seed',
          operationId: hostTestOperationId(),
          fingerprint: `chat-saved-${index}`
        },
        now: NOW
      })
    }
    setStructuredAgentSessionHost(host)
    const connected = await openStatusStream('connected', 'runtime')
    expect(sentNotes(connected)).toBe(count)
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
    let saved = io.read()
    const save = store.updateRecord
    store.updateRecord = (sessionId, command, check) =>
      save(sessionId, command, check).then((result) => {
        saved = io.read()
        one.mockClear()
        all.mockClear()
        return result
      })
    try {
      connected.length = 0
      const costs: unknown[] = []
      connected.push = (event) => {
        if (event.type === 'snapshot') {
          const records = one.mock.calls.length
          costs.push({ ...io.delta(saved), records, lists: all.mock.calls.length })
        }
        return Array.prototype.push.call(connected, event)
      }
      turn('completed')
      await eventually(() => expect(sentAges(connected)).toEqual([NOW + 9_000]))
      await io.settled(() => host.flushAllStreamedEvents())
      expect(sentNotes(connected)).toBe(1)
      // From the saved edge to its note: this chat's record in memory, no other chat's and no file.
      expect(costs).toEqual([{ fs: 0, rpc: 0, sql: 0, records: 2, lists: 0 }])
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
