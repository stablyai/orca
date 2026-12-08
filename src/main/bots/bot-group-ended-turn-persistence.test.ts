import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { completedGroupReplies } from './bot-group-completed-replies'
import { readBotGroup } from './bot-group-delivery'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'
import { readBotGroupReplies } from './bot-group-transcript-read'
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
      list: () => [{ id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' }]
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

describe('ended group turn persistence and bounded room reads', () => {
  it('reopens a paired-host reply at completion time without losing its original request', async () => {
    const { groups } = openRuntime()
    seedGroup(groups)
    const groupId = 'room-1'
    const original = groups.store.append({
      id: 'original-request',
      groupId,
      author: { kind: 'owner' },
      text: 'Ask the paired bot for the result',
      createdAt: 1,
      turns: [{ ...TURN, operationId: 'original-operation' }]
    })
    const mailbox = `orca_session_id:${SESSION}`
    const conversation = db.openHomePeerMailConversation({
      environmentId: 'paired-host',
      peerFingerprint: 'paired-host-fingerprint',
      localParty: mailbox,
      localPaneKey: null
    })
    groups.store.bindPeerMail('peer-question', 'original-operation')
    db.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:paired-bot',
      message: {
        id: 'peer-reply',
        from: 'Paired bot',
        to: mailbox,
        subject: 'Re: Result',
        type: 'status',
        replyTo: 'peer-question'
      }
    })
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      dispatchId: null,
      operationId: 'reply-operation',
      expectedRuntimeFence: 1,
      stillOwed: () => true,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox,
            dispatchId: null,
            messages: [{ messageId: 'peer-reply', runId: '', from: 'Paired bot' }]
          }
        }
      }
    })
    const wake = groups.store.operationMessage('reply-operation')!
    groups.store.append({
      id: 'newer-post',
      groupId,
      author: { kind: 'owner' },
      text: 'A separate request',
      createdAt: wake.createdAt + 1,
      turns: []
    })
    journal.mockResolvedValueOnce({
      snapshot: turnSnapshot(
        'reply-operation',
        { outcome: 'success', completedAt: wake.createdAt + 2 },
        say('The paired bot finished.')
      )
    })
    await noteBotGroupMemberReply(groups.runtime, SESSION, 'reply-operation')

    db.close()
    const reopened = openRuntime().groups
    const page = await readBotGroupTranscript(
      async (query) => reopened.read({ groupId, ...query }),
      null
    )
    expect(page.messages.find((message) => message.id === wake.id)).toMatchObject({
      rootRequestId: original.id,
      rootSequence: original.sequence
    })
    expect(botGroupRoomTimeline(page.messages, page.replies).slice(-2)).toMatchObject([
      { id: 'newer-post' },
      {
        detached: true,
        rootRequestId: original.id,
        turns: [{ operationId: 'reply-operation', reply: 'The paired bot finished.' }]
      }
    ])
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
})
