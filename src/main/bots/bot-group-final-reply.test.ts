import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../startup/quit/host-shutdown-state'
import { completedGroupReplies } from './bot-group-completed-replies'
import { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const tool: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: {},
  state: 'completed'
}

function snapshot(
  id: string,
  outcome: 'success' | 'failure' | undefined,
  ...steps: AgentJournalItemBody[]
) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    { kind: 'turn', state: 'completed', turnId: id, userItemId, completedAt: 20, outcome },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the item' }] },
    ...steps
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: 20,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-final-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    bots: {
      assertEnabled: () => {},
      enabled: () => true,
      list: () => [
        { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
        { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' },
        { id: 'bot-2', name: 'Eve', avatar: null, agent: 'claude' }
      ]
    },
    notifyBotGroupsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement and history only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-1'
  store.put({
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' },
      { botId: 'bot-2', sessionId: 'bot-group-member-eve' }
    ],
    replyMode: { kind: 'all' }
  })
  const append = (id: string) =>
    store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [{ ...TURN, operationId: id }]
    })
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  return { groups, store, groupId, append, restart }
}

it('publishes final room prose while keeping legacy archived answers in context', async () => {
  const { groups, store, groupId, append } = room()
  const cases = [
    { id: 'answer', outcome: 'success', steps: [say('@Bob let me check'), tool, say('done')] },
    { id: 'failed', outcome: 'failure', steps: [say('Partial answer')] },
    { id: 'tool-only', outcome: 'success', steps: [say('Looking'), tool] }
  ] as const
  for (const { id, outcome, steps } of cases) {
    append(id)
    journal.mockResolvedValueOnce({ snapshot: snapshot(id, outcome, ...steps) })
    await noteBotGroupMemberReply(groups.runtime, SESSION, id)
  }
  expect(store.messages(groupId).some(({ mentioned }) => mentioned)).toBe(false)
  expect(cases.map(({ id }) => store.message(id)?.turns[0]?.reply)).toEqual(['done', null, null])

  const legacy = append('legacy')
  const frozen = indexFrozenBotGroupJournal(snapshot('legacy', undefined, say('Archived answer.')))
  store.update({
    ...legacy,
    turns: [{ ...legacy.turns[0]!, revoked: true, frozenItems: frozen('legacy').items }]
  })
  expect(await completedGroupReplies(groups, [store.message('legacy')!])).toEqual(
    new Map([['legacy', 'Archived answer.']])
  )
})

it('replays an ordinary reply at its original place and hands it off once on veto', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say('@Bob finish')) })
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'original', after: 1 }])
  expect(store.message('original')?.turns[0].reply).toBeUndefined()
  const later = store.append({
    id: 'later',
    groupId,
    author: { kind: 'owner' },
    text: 'Newer post',
    createdAt: 30,
    turns: []
  })
  store.setLatest(groupId, { authorName: null, text: later.text, at: 30 }, { post: later.sequence })
  clearHostQuitPending()
  await vi.waitFor(() => {
    expect(store.message('original')?.turns[0].handedOff).toEqual(['bot-1'])
    expect(groups.deliveries.size).toBe(0)
  })
  expect(store.messages(groupId).filter((line) => line.mentioned)).toHaveLength(1)
  expect(store.listing()[0].latest?.text).toBe('Newer post')
})

it('recovers a completed owner turn and both peer handoffs once after restart', async () => {
  const { groups, groupId, append, restart } = room()
  append('original')
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  const restored = restart()
  clearHostQuitPending()
  journal.mockResolvedValueOnce({
    snapshot: snapshot('original', 'success', say('@Bob @Eve finish'))
  })
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  expect(restored.store.listing()[0].latest?.text).toBe('@Bob @Eve finish')
  expect(restored.store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-1',
    'handoff:original:bot-2'
  ])
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('keeps a recovered mention replayable if ownership ends while the room queue is held', async () => {
  const { groups, store, groupId, append } = room()
  const root = append('original')
  store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Started' }] })
  store.append({
    id: 'mail:report',
    groupId,
    rootRequestId: root.id,
    rootSequence: root.sequence,
    author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
    text: 'Worker done',
    createdAt: 5,
    mailFollowUp: true,
    turns: [{ ...TURN, operationId: 'report', mailbox: true }]
  })
  const end = { snapshot: snapshot('report', 'success', say('@Bob finish')) }
  journal.mockResolvedValueOnce(end)
  const lock = Promise.withResolvers<void>()
  groups.queues.set(groupId, lock.promise)
  let current = true
  const recovery = resumeBotGroupReplies(groups, () => current)
  await vi.waitFor(() => expect(groups.queues.get(groupId)).not.toBe(lock.promise))
  current = false
  lock.resolve()
  await recovery
  expect(store.message('mail:report')?.turns[0].handedOff).toBeUndefined()
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'report' }])
  journal.mockResolvedValueOnce(end)
  await resumeBotGroupReplies(groups, () => true)
  expect(store.message('mail:report')?.turns[0].handedOff).toEqual(['bot-1'])
  expect(store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})

it('settles both mention reservations when only one journal read finishes during quit', async () => {
  const { groups, store, append } = room()
  append('original')
  journal.mockResolvedValueOnce({
    snapshot: snapshot('original', 'success', say('@Bob @Eve finish'))
  })
  const bob = Promise.withResolvers<boolean>()
  const eve = Promise.withResolvers<boolean>()
  operationSent.mockReturnValueOnce(bob.promise).mockReturnValueOnce(eve.promise)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  expect(store.pending()).toHaveLength(2)
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  bob.resolve(true)
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(1))
  expect(store.pending()).toHaveLength(2)
  clearHostQuitPending()
  groups.resumePending(() => true)
  eve.resolve(true)
  await vi.waitFor(() => expect(store.pending()).toEqual([]))
})

it.each([
  'listBotGroups',
  'listBotGroupMessages',
  'storedBotGroupReplyOrder',
  'reserveBotGroupReplyIntent'
] as const)(
  'keeps a completed turn’s position and mention through contention in %s',
  async (method) => {
    const { groups, store, groupId, append } = room()
    append('original')
    journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say('@Bob finish')) })
    vi.spyOn(groups.db, method).mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY')
    })
    const completion = noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
    store.append(
      { id: 'newer', groupId, author: { kind: 'owner' }, text: 'Newer', createdAt: 30, turns: [] },
      undefined,
      (post) => post.text
    )
    await completion
    expect(store.message('original')?.turns[0].handedOff).toEqual(['bot-1'])
    expect(store.listing()[0].latest?.text).toBe('Newer')
    expect(store.pendingReplyIntents(0)).toEqual([])
    await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  }
)
