import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { DISPATCH_REJECTED_CANCELLED } from '../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { foldBotGroupPeerExchanges } from '../../shared/bots/bot-group-peer-exchange'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { botAnswerPayload } from '../runtime/rpc/methods/orchestration/messaging/bot-request-answer'
import { completedGroupReplies } from './bot-group-completed-replies'
import { readBotGroup } from './bot-group-delivery'
import { makeBot } from './bot-finished-chat-close.test-fixture'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'
import { readBotGroupReplies } from './bot-group-transcript-read'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal })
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

function turnSnapshot(
  id: string,
  options: {
    state?: 'completed' | 'interrupted'
    outcome?: AgentJournalTurnOutcome
    durationMs?: number
    startedAt?: number
    completedAt?: number
  },
  ...steps: AgentJournalItemBody[]
) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    {
      kind: 'turn',
      state: options.state ?? 'completed',
      turnId: id,
      userItemId,
      ...(options.outcome ? { outcome: options.outcome } : {}),
      ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
      ...(options.startedAt !== undefined ? { startedAt: options.startedAt } : {}),
      ...(options.completedAt !== undefined ? { completedAt: options.completedAt } : {})
    },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the repo' }] },
    ...steps
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: options.completedAt ?? 20,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-ended-turn-'))
  journal.mockReset()
})

afterEach(() => {
  db?.close()
  rmSync(directory, { recursive: true, force: true })
})

function openRuntime() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const changed = vi.fn()
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      assertEnabled: () => {},
      list: () => [
        { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
        { id: 'bot-1', name: 'Peer', avatar: null, agent: 'claude' }
      ]
    },
    notifyBotGroupsChanged: changed
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise real group persistence and RPC with stubbed host ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { groups, changed }
}

function seedGroup(groups: ReturnType<typeof openRuntime>['groups'], id = 'room-1') {
  groups.store.put({
    id,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    threads: [{ id: 'thread-1', createdAt: 0, members: [{ botId: 'bot-0', sessionId: SESSION }] }],
    replyMode: { kind: 'all' }
  })
}

const said = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

/** The owner's post `open`, on which Scout asked Peer and now reads its reply. */
function seedExchange(groups: ReturnType<typeof openRuntime>['groups']) {
  const groupId = 'room-1'
  seedGroup(groups)
  const PEER = 'bot-group-member-peer'
  const room = groups.store.get(groupId)
  groups.store.put({ ...room, members: [...room.members, { botId: 'bot-1', sessionId: PEER }] })
  const post = (id: string) =>
    groups.store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Plan the release',
      createdAt: 10,
      turns: [{ ...TURN, operationId: id }]
    })
  const { sequence } = post('open')
  const runId = db.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const message = { runId, subject: 'When?', from: `orca_session_id:${SESSION}` }
  const scope = { id: groupId, rootRequestId: 'open', rootSequence: sequence }
  const asked = db.admitBotRequest({
    rootKey: 'open',
    fromBotId: 'bot-0',
    toBotId: 'bot-1',
    purpose: 'question',
    depth: 1,
    record: JSON.stringify({
      purpose: 'question',
      fromBotId: 'bot-0',
      fromBotName: 'Scout',
      toBotId: 'bot-1',
      toBotName: 'Peer',
      askers: [{ kind: 'owner' }],
      request: 'Plan the release',
      conversation: null,
      group: { ...scope, sourceSessionId: SESSION, targetSessionId: PEER }
    }),
    message: { ...message, to: `orca_session_id:${PEER}`, type: 'question' }
  })
  if (asked.kind !== 'sent') {
    throw new Error('The request was not admitted.')
  }
  const deliver = (sessionId: string, operationId: string, messageId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId,
      operationId,
      body: { from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } } }
    } as never)
  deliver(PEER, 'asked', asked.message.id)
  const line = groups.store.operationMessage('asked')!
  groups.store.update({
    ...line,
    turns: [{ ...line.turns[0]!, reply: null, answer: 'Thursday', outcome: 'success' }]
  })
  const reply = db.insertMessage({
    ...message,
    from: `orca_session_id:${PEER}`,
    to: `orca_session_id:${SESSION}`,
    threadId: asked.message.id,
    replyTo: asked.message.id,
    payload: botAnswerPayload(db, asked.message)
  })
  deliver(SESSION, 'read', reply.id)
  return post
}

function steer(
  snapshot: ReturnType<typeof turnSnapshot>,
  clientMessageId: string,
  row: number,
  turnItemId: string
) {
  snapshot.submissions.push(
    journalSubmission({
      clientMessageId,
      providerItemId: snapshot.items[row]!.itemId,
      answeredInTurn: { via: 'steer', turnItemId }
    })
  )
}

/** The room as a reader opens it after a restart. */
function reopenedRoom() {
  db.close()
  return foldBotGroupPeerExchanges(readBotGroup(openRuntime().groups, 'room-1').messages).map(
    ({ id, turns, exchanges }) => ({
      operation: turns[0]!.operationId,
      reply: turns[0]!.reply,
      folded: exchanges?.get(id)?.map((row) => row.turns[0]?.operationId)
    })
  )
}

describe('ended group turn persistence and bounded room reads', () => {
  it('recovers each follow-up boundary when the turn ended before its reply was saved', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    const posts = ['first', 'second', 'third'].map((operationId) =>
      groups.store.append({
        id: operationId,
        groupId,
        author: { kind: 'owner' },
        text: operationId,
        createdAt: 10,
        turns: [{ ...TURN, operationId }]
      })
    )
    const prompt = (text: string): AgentJournalItemBody => ({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    })
    const snapshot = turnSnapshot('first', {}, prompt('second'), prompt('third'), say('Done'))
    for (const [id, row] of [
      ['second', 2],
      ['third', 3]
    ] as const) {
      snapshot.submissions.push(
        journalSubmission({
          clientMessageId: `${id}-attempt`,
          queuedMessageId: id,
          providerItemId: snapshot.items[row].itemId,
          answeredInTurn: { via: 'steer', turnItemId: 'first' }
        })
      )
    }
    journal.mockResolvedValueOnce({ snapshot })
    await completedGroupReplies(groups, posts, { groupId })
    expect(groups.store.message('first')?.turns[0]).toMatchObject({
      reply: null,
      continuedBy: 'second'
    })
    expect(groups.store.message('second')?.turns[0]).toMatchObject({
      reply: null,
      continuedBy: 'third'
    })
    expect(groups.store.message('third')?.turns[0].reply).toBe('Done')
  })

  it('keeps a mail wake steered into a running turn from saving that turn as its own', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    const posts = [
      groups.store.append({
        id: 'open',
        groupId,
        author: { kind: 'owner' },
        text: 'Plan the release',
        createdAt: 10,
        turns: [{ ...TURN, operationId: 'open' }]
      }),
      groups.store.append({
        id: 'mail',
        groupId,
        author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
        text: "Scout read Peer's reply",
        createdAt: 11,
        turns: [{ ...TURN, operationId: 'mail', mailbox: true }]
      })
    ]
    const snapshot = turnSnapshot(
      'open',
      { outcome: 'success', durationMs: 1_080_821 },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Peer replied' }] },
      say('Summary')
    )
    snapshot.submissions.push(
      journalSubmission({
        clientMessageId: 'mail',
        providerItemId: snapshot.items[2].itemId,
        answeredInTurn: { via: 'steer', turnItemId: 'open' }
      })
    )
    journal.mockResolvedValueOnce({ snapshot })
    await completedGroupReplies(groups, posts, { groupId })
    expect(groups.store.message('open')?.turns[0]).toMatchObject({
      reply: 'Summary',
      durationMs: 1_080_821
    })
    const mail = groups.store.message('mail')?.turns[0]
    expect(mail?.durationMs).toBeUndefined()
    expect(mail?.outcome).toBeUndefined()
    expect(mail).toMatchObject({ reply: null, openerKeepsTurn: true })
  })

  it('folds a peer exchange into the answer that read it, by links saved as mail lands and turns end', async () => {
    const { groups } = openRuntime()
    const post = seedExchange(groups)
    post('lunch')
    // Scout answers with the reply it read, then its owner's next post joins the same turn.
    const snapshot = turnSnapshot(
      'open',
      { outcome: 'success' },
      said('Peer replied'),
      say('Release on Thursday'),
      said('And lunch?'),
      say('Noon')
    )
    steer(snapshot, 'read', 2, 'open')
    steer(snapshot, 'lunch', 4, 'open')
    journal.mockResolvedValueOnce({ snapshot })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'open')

    expect(reopenedRoom()).toEqual([
      { operation: 'open', reply: 'Release on Thursday', folded: ['asked', 'read'] },
      { operation: 'lunch', reply: 'Noon', folded: undefined }
    ])
  })

  it('leaves a peer exchange in the room when the asker said nothing after reading the reply', async () => {
    const { groups } = openRuntime()
    seedExchange(groups)
    const snapshot = turnSnapshot(
      'open',
      { outcome: 'success' },
      say('Friday, I think'),
      said('Peer replied')
    )
    steer(snapshot, 'read', 3, 'open')
    journal.mockResolvedValueOnce({ snapshot })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'open')

    expect(reopenedRoom()).toEqual([
      { operation: 'open', reply: 'Friday, I think', folded: undefined },
      { operation: 'asked', reply: null, folded: undefined },
      { operation: 'read', reply: null, folded: undefined }
    ])
  })

  it('folds a peer exchange into an answer that was cut after reading it and carried on', async () => {
    const { groups } = openRuntime()
    seedExchange(groups)
    const cut = turnSnapshot(
      'open',
      { outcome: 'failure' },
      say('Asking Peer'),
      said('Peer replied')
    )
    steer(cut, 'read', 3, 'open')
    journal.mockResolvedValueOnce({ snapshot: cut })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'open')

    const carriedOn = turnSnapshot('go-on', { outcome: 'success' }, say('Release on Thursday'))
    const [send] = carriedOn.submissions
    const snapshot = {
      items: [...cut.items, ...carriedOn.items],
      submissions: [...cut.submissions, { ...send!, origin: 'host' as const }]
    }
    journal.mockResolvedValueOnce({ snapshot })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'go-on')

    expect(reopenedRoom()).toEqual([
      { operation: 'open', reply: 'Release on Thursday', folded: ['asked', 'read'] }
    ])
  })

  it('keeps retired turn journals out of a cold room page while preserving their lazy reads and older pages', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const analysis = 'Archived reasoning.\n'.repeat(8_000)
    for (let index = 1; index <= 41; index += 1) {
      const operationId = `retired-${index}`
      const frozenItems = turnSnapshot(
        operationId,
        { outcome: 'success', durationMs: 45_000 },
        {
          kind: 'message',
          role: 'reasoning',
          state: 'completed',
          blocks: [{ type: 'text', text: analysis }]
        },
        say(`Archived answer ${index}.`)
      ).items
      groups.store.append({
        id: `post-${index}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: `Question ${index}`,
        createdAt: index,
        turns: [{ ...TURN, operationId, revoked: true, frozenItems }]
      })
    }

    db.close()
    const reopened = openRuntime().groups
    const page = readBotGroup(reopened, 'room-1')
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4 * 1024 * 1024)
    expect(page.messages).toHaveLength(40)
    expect(page.messages[0]?.id).toBe('post-2')
    expect(page.hasEarlier).toBe(true)
    expect(page.messages.at(-1)?.turns[0]).toMatchObject({
      operationId: 'retired-41',
      reply: 'Archived answer 41.',
      outcome: 'success',
      durationMs: 45_000
    })
    expect(page.messages.every((message) => message.turns[0]?.frozenItems === undefined)).toBe(true)

    const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.turnRows')!
    const result = await rpc.handler(
      rpc.params.parse({ groupId: 'room-1', operationId: 'retired-41' }),
      { runtime: reopened.runtime, caller: { kind: 'paired-device', deviceId: 'phone' } }
    )
    expect(result.items).toEqual(reopened.store.message('post-41')?.turns[0]?.frozenItems)
    expect(result.items[2]?.body).toEqual({
      kind: 'message',
      role: 'reasoning',
      state: 'completed',
      blocks: [{ type: 'text', text: analysis }]
    })
    expect(reopened.store.message('post-41')?.turns[0]?.reply).toBeUndefined()
    const earlier = readBotGroup(reopened, 'room-1', page.messages[0]?.sequence)
    expect(earlier.messages.map((message) => message.id)).toEqual(['post-1'])
    expect(earlier.hasEarlier).toBe(false)
  })

  it('saves reply, outcome, and durationMs, notifies the room, bounds previews at 4,000 units, and survives empty journal windows', async () => {
    const { groups, changed } = openRuntime()
    seedGroup(groups)
    const longReply = 'A'.repeat(4_050)
    const exactReply = 'B'.repeat(4_000)

    const append = (id: string) =>
      groups.store.append({
        id,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: `Ask ${id}`,
        createdAt: 10,
        turns: [{ ...TURN, operationId: id }]
      })

    append('op-long')
    append('op-exact')
    append('op-stopped')
    append('op-failed')
    append('op-quiet')
    append('op-legacy')

    // Settle an older turn first and verify groups.changed fires even when it is not latest.
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'op-long',
        { outcome: 'success', durationMs: 2_700_000 },
        say(longReply)
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-long')
    expect(changed).toHaveBeenLastCalledWith(['room-1'])

    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'op-exact',
        { outcome: 'success', startedAt: 1_000, completedAt: 5_000 },
        say(exactReply)
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-exact')

    changed.mockClear()
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot('op-stopped', { outcome: 'cancellation', durationMs: 4_000 })
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-stopped')
    expect(changed).toHaveBeenCalledWith(['room-1'])

    changed.mockClear()
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'op-failed',
        { outcome: 'failure', durationMs: 72_000 },
        say('Partial')
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-failed')
    expect(changed).toHaveBeenCalledWith(['room-1'])

    // Quiet wake must not store NO_REPLY as a visible reply.
    changed.mockClear()
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot('op-quiet', { outcome: 'success', durationMs: 1_500 }, say('NO_REPLY'))
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-quiet')
    expect(changed).toHaveBeenCalledWith(['room-1'])
    expect(groups.store.message('op-quiet')?.turns[0]?.reply).toBeNull()

    // Legacy backfill via completedGroupReplies saves outcome + durationMs and notifies the room.
    changed.mockClear()
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'op-legacy',
        { outcome: 'success', startedAt: 100, completedAt: 6_100 },
        say('Backfilled answer')
      )
    })
    const completed = await completedGroupReplies(groups, [groups.store.message('op-legacy')!])
    expect(completed.get('op-legacy')).toBe('Backfilled answer')
    expect(changed).toHaveBeenCalledWith(['room-1'])

    // Reopen SQLite cleanly with an empty journal window; room page must still return saved ends.
    db.close()
    const reopened = openRuntime().groups
    const page = readBotGroup(reopened, 'room-1')
    const byId = new Map(page.messages.map((message) => [message.id, message.turns[0]!]))

    expect(byId.get('op-long')).toMatchObject({
      reply: `${'A'.repeat(4_000)}\u2026`,
      outcome: 'success',
      durationMs: 2_700_000
    })
    expect(byId.get('op-exact')).toMatchObject({
      reply: exactReply,
      outcome: 'success',
      durationMs: 4_000
    })
    expect(byId.get('op-stopped')).toMatchObject({
      reply: null,
      outcome: 'cancellation',
      durationMs: 4_000
    })
    expect(byId.get('op-failed')).toMatchObject({
      reply: null,
      outcome: 'failure',
      durationMs: 72_000
    })
    expect(byId.get('op-quiet')).toMatchObject({
      reply: null,
      outcome: 'success',
      durationMs: 1_500
    })
    expect(byId.get('op-legacy')).toMatchObject({
      reply: 'Backfilled answer',
      outcome: 'success',
      durationMs: 6_000
    })
  })

  it('saves the answer Orca carried on after a cut, and keeps it when the cut is read late', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    groups.store.append({
      id: 'ask',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'When does the ferry leave?',
      createdAt: 10,
      turns: [{ ...TURN, operationId: 'ask' }]
    })
    const cut = turnSnapshot('ask', { outcome: 'failure', durationMs: 9_000 })
    const carriedOn = turnSnapshot(
      'orca-continue',
      { outcome: 'success', durationMs: 2_000 },
      say('At noon.')
    )
    const snapshot = {
      items: [
        ...cut.items,
        ...carriedOn.items.map((item) => ({ ...item, sequence: item.sequence + 10 }))
      ],
      submissions: [
        ...cut.submissions,
        ...carriedOn.submissions.map((send) => ({ ...send, origin: 'host' as const }))
      ]
    }
    const answered = { reply: 'At noon.', outcome: 'success', durationMs: 2_000 }
    journal.mockResolvedValue({ snapshot })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'orca-continue')
    expect(groups.store.message('ask')?.turns[0]).toMatchObject(answered)
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'ask')
    expect(groups.store.message('ask')?.turns[0]).toMatchObject(answered)
  })

  it('serves bots.groups.turnRows with room/thread access checks, frozenItems shortcut, and abort support', async () => {
    const { groups } = openRuntime()
    seedGroup(groups, 'room-1')
    seedGroup(groups, 'room-2')

    const frozenItem: AgentJournalRenderItem = {
      itemId: 'frozen-1',
      revision: 1,
      sequence: 1,
      observedAt: 10,
      body: say('Frozen text')
    }
    groups.store.append({
      id: 'post-frozen',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Frozen',
      createdAt: 1,
      turns: [{ ...TURN, operationId: 'op-frozen', frozenItems: [frozenItem] }]
    })
    groups.store.append({
      id: 'post-thread',
      groupId: 'room-1',
      threadId: 'thread-1',
      author: { kind: 'owner' },
      text: 'In thread',
      createdAt: 2,
      turns: [{ ...TURN, operationId: 'op-thread' }]
    })

    const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.turnRows')!
    const call = async (params: Record<string, unknown>, signal?: AbortSignal) =>
      rpc.handler(rpc.params.parse(params), {
        runtime: groups.runtime,
        caller: { kind: 'desktop' },
        signal
      })

    // Returns frozenItems without touching the journal.
    await expect(call({ groupId: 'room-1', operationId: 'op-frozen' })).resolves.toEqual({
      items: [frozenItem]
    })
    expect(journal).not.toHaveBeenCalled()

    // Rejects cross-group and cross-thread operation lookups (returns empty without reading journal).
    await expect(call({ groupId: 'room-2', operationId: 'op-thread' })).resolves.toEqual({
      items: []
    })
    await expect(call({ groupId: 'room-1', operationId: 'op-thread' })).resolves.toEqual({
      items: []
    })
    expect(journal).not.toHaveBeenCalled()

    // Reads matching thread turn through bounded operationWindow (throughAnchoredTurns + anchorsOnly).
    const snap = turnSnapshot('op-thread', { outcome: 'success', durationMs: 3_000 }, say('Done'))
    journal.mockResolvedValueOnce({ snapshot: snap })
    await expect(
      call({
        groupId: 'room-1',
        threadId: 'thread-1',
        operationId: 'op-thread'
      })
    ).resolves.toEqual({ items: snap.items })
    expect(journal).toHaveBeenCalledWith(
      {
        operationIds: ['op-thread'],
        throughAnchoredTurns: true,
        anchorsOnly: true,
        withoutToolOutput: true
      },
      { signal: undefined }
    )

    // Pre-aborted RPC signal fails before reading the journal.
    journal.mockClear()
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      call({ groupId: 'room-1', threadId: 'thread-1', operationId: 'op-thread' }, aborted.signal)
    ).rejects.toThrow()
    expect(journal).not.toHaveBeenCalled()
  })

  it('persists outcome and durationMs onto detached reply excerpts for records exceeding 32 KiB', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const wake = groups.store.append({
      id: 'mail:large-follow-up',
      groupId: 'room-1',
      author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
      text: 'x'.repeat(36_000),
      createdAt: 10,
      mailFollowUp: true,
      turns: [{ ...TURN, operationId: 'op-detached', mailbox: true }]
    })
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'op-detached',
        { outcome: 'success', durationMs: 45_000 },
        say('Finished follow-up')
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'op-detached')

    const cursor = groups.store.roomReplies.latestBotGroupReplyId('room-1', undefined)
    const detached = readBotGroupReplies(groups, 'room-1', undefined, {
      first: wake.sequence,
      last: wake.sequence,
      throughId: cursor
    })
    expect(detached.replies?.[0]?.turn).toMatchObject({
      operationId: 'op-detached',
      reply: 'Finished follow-up',
      outcome: 'success',
      durationMs: 45_000
    })
  })

  it('quotes the posts a member missed when its last turn was refused before reaching its chat', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    for (const [id, text, turns] of [
      ['asked', '@Scout plan it', [{ ...TURN, operationId: 'asked', reply: 'Planned' }]],
      ['note', 'Ship on Friday', []],
      ['dropped', '@Scout ready?', [{ ...TURN, operationId: 'dropped' }]]
    ] as const) {
      groups.store.append({
        id,
        groupId,
        author: { kind: 'owner' },
        text,
        createdAt: 1,
        turns: [...turns]
      })
    }
    const refused = {
      dispatchState: 'rejected',
      reason: DISPATCH_REJECTED_CANCELLED,
      rejection: agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
      answeredInTurn: null
    } satisfies Partial<AgentJournalSubmission>
    const contextAfter = async (...submissions: AgentJournalSubmission[]) => {
      journal.mockResolvedValueOnce({ snapshot: { items: [], submissions } })
      const bot = { ...makeBot(), id: TURN.botId, name: TURN.botName }
      const { contexts } = await reserveGroupTurns(
        groups,
        groups.store.get(groupId),
        undefined,
        [bot],
        [bot.id],
        () => 'next'
      )
      return JSON.parse(contexts.get('next') ?? '')
    }
    expect(
      await contextAfter(journalSubmission({ clientMessageId: 'dropped', ...refused }))
    ).toEqual([
      { author: { kind: 'owner' }, text: 'Ship on Friday' },
      { author: { kind: 'owner' }, text: '@Scout ready?' }
    ])
    // A queued card sent again counts by its latest attempt.
    const retried = await contextAfter(
      journalSubmission({ clientMessageId: 'dropped-1', queuedMessageId: 'dropped', ...refused }),
      journalSubmission({ clientMessageId: 'dropped-2', queuedMessageId: 'dropped' })
    )
    expect(retried).toEqual([])
  })
})
