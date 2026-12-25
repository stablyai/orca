// #49022 rebased onto #53390: `bot item add` in the bot's own chat reads its calling turn once, and
// takes where its work started, whom it acts for and the request it acts on all from that read. Only
// a turn that read can't settle (a worker's report or Orca's own continue opened it) is read again,
// as the send path reads it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { addItem } from './bots-items-add'
import { countIo } from '../../../../shared/testing/operation-count.test-support'
import { createOrchestrationRpcHarness } from './orchestration/rpc-test-harness'

const HOME = 'orca_session_id:home'

vi.mock('./bots-items-caller', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  itemsWriter: (sessionId: string) => ({
    bot: { id: 'coordinator', name: 'Coordinator' },
    actor: { kind: 'bot', botId: 'coordinator', chatId: HOME },
    sessionId,
    source: { kind: 'home', title: null }
  })
}))

const row = (itemId: string, at: number, body: unknown): AgentJournalRenderItem =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields the reader reads.
  ({ itemId, revision: 1, sequence: at, observedAt: at, body }) as AgentJournalRenderItem
const turn = (itemId: string, userItemId: string, at: number) =>
  row(itemId, at, { kind: 'turn', turnId: `p-${itemId}`, state: 'running', userItemId })
const OWNER_TURN = [
  row('u1', 1000, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Build a board' }],
    typedBy: { by: 'host' }
  }),
  turn('t1', 'u1', 1001)
]
const REPORT_TURN = [
  row('m2', 2000, {
    kind: 'message',
    role: 'user',
    blocks: [],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: HOME,
        dispatchId: null,
        messages: [{ messageId: 'report', runId: 'run', from: 'term_worker' }]
      }
    }
  }),
  turn('t2', 'm2', 2001)
]
// Orca's own continue after a restart: a host send its restart continuation noted as continued.
const CONTINUE_TURN = [
  row('r3', 3000, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Resume.' }] }),
  row(
    agentJournalItemKey({ provider: 'orca', clientMessageId: 'restart-continuation:home:3' }),
    3001,
    {
      kind: 'status',
      text: 'Continued after restart'
    }
  ),
  turn('t3', 'r3', 3002)
]
const sent = (itemId: string, by: Partial<AgentJournalSubmission>): AgentJournalSubmission =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a submission with only the fields the reader reads.
  ({ clientMessageId: `send-${itemId}`, providerItemId: itemId, ...by }) as AgentJournalSubmission
const SENDS = [
  sent('u1', { origin: 'client', source: { kind: 'user' } }),
  sent('r3', { origin: 'host' })
]

const harness = createOrchestrationRpcHarness()
let store: BotItemsStore
let turns: AgentJournalRenderItem[][]
let io: ReturnType<typeof countIo>
beforeEach(() => {
  store = BotItemsStore.open(':memory:')
  io = countIo()
  const reads = {
    promptItem: async () => null,
    // The newest `latestTurns` turns, as the journal's index reads them.
    operationWindow: async ({ latestTurns }: { latestTurns: number }) => ({
      complete: latestTurns >= turns.length,
      snapshot: { items: turns.slice(-latestTurns).flat(), submissions: SENDS }
    })
  }
  io.spy('rpc', reads, 'operationWindow')
  const host = {
    deps: { store: { getConversation: () => null, listConversations: () => [] } },
    journalReads: async () => reads
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the journal reads an add makes.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
})
afterEach(() => {
  io.restore()
  setStructuredAgentSessionHost(null)
  harness.cleanup()
  store.dispose()
})

async function add(): Promise<string> {
  const { db, runtime } = harness.setup()
  db.recordBotConversationActsFor(HOME, { actsFor: [{ kind: 'owner' }] })
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the in-memory store answers the calls an add makes.
  vi.spyOn(runtime.botItems, 'store').mockReturnValue(store as unknown as BotItemsRemote)
  const { item } = await addItem(
    { title: 'Seed list' },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an add reads only these fields of the context.
    { runtime, orchestrationCaller: { sessionId: HOME } } as unknown as Parameters<
      typeof addItem
    >[1]
  )
  return item.uid
}

it('reads the calling turn once for whom an item acts for and the request it came from', async () => {
  turns = [OWNER_TURN]
  let before = io.read()
  const uid = await add()
  expect(io.delta(before).rpc).toBe(1)
  expect(store.madeActsFor(uid)).toEqual([{ kind: 'owner' }])
  expect(store.madeFacts([uid]).origins[uid]).toEqual({
    rootKey: `${HOME}:u1`,
    kind: 'owner',
    at: 1000,
    request: 'Build a board'
  })

  // A turn only a worker's report woke: read again as a send reads it, back to the owner's turn.
  turns = [OWNER_TURN, REPORT_TURN]
  before = io.read()
  const later = await add()
  expect(io.delta(before).rpc).toBe(2)
  expect(store.madeActsFor(later)).toBeNull()
  expect(store.madeFacts([later]).origins[later]?.rootKey).toBe(`${HOME}:u1`)

  // Orca's own continue: read again, so the item keeps the request of the turn it resumes.
  turns = [OWNER_TURN, CONTINUE_TURN]
  before = io.read()
  const resumed = await add()
  expect(io.delta(before).rpc).toBe(2)
  expect(store.madeFacts([resumed]).origins[resumed]?.rootKey).toBe(`${HOME}:u1`)
})
