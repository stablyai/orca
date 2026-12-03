import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { botGroupRoomRowTurns, botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupReplyRefresh,
  reduceBotGroupTranscript
} from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mailRoot } from './bot-group-mail-root'
import { narrowGroupMailBatch, reserveGroupMailTurn } from './bot-group-peer-requests'
import { startsBotGroupRequest } from '../../shared/bots/bot-group-schema'
import { runtimeBotGroups } from './bot-group-runtime'
import { readBotGroup } from './bot-group-transcript-read'
import { handleBotGroupRead } from '../runtime/rpc/methods/bot-groups'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({ journalReads: () => ({ operationWindow: journal }) })
}))

const SESSION = 'bot-group-member-scout'
const report = (dispatchId: string) => ({
  id: `msg-${dispatchId}`,
  thread_id: null,
  from_handle: `dispatch:${dispatchId}`
})

const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

let directory: string
let db: OrchestrationDb
let runId: string

function open() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const bots = {
    list: () => [{ id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' }],
    assertEnabled: () => {}
  }
  const runtime = { getOrchestrationDb: () => db, bots, notifyBotGroupsChanged: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room mail uses the DB, bot list and change notice.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { groups }
}

function start(followUpOf?: string): string {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'w',
    taskRunId: runId,
    startOptions: {},
    ...(followUpOf ? { followUpOf } : {})
  }).dispatch.id
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-room-follow-up-'))
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

/** Scout's room, where a human post's turn `op-1` started worker `first`. */
function room() {
  const { groups } = open()
  const { store } = groups
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  store.append({
    id: 'post-1',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: [{ ...TURN, operationId: 'op-1' }]
  })
  runId = db.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const first = start()
  store.bindWorker(first, 'op-1')
  return { groups, first }
}

describe("a room worker's follow-up reports", () => {
  it.each([
    { wake: 'worker', gap: 0 },
    { wake: 'worker', gap: 40 },
    { wake: 'items', gap: 40 },
    { wake: 'worker', gap: 0, late: true },
    { wake: 'worker', gap: 0, recover: true }
  ])(
    'posts a completed $wake reply after the newer owner post (gap=$gap, delayed=$late, recover=$recover)',
    async ({ wake, gap, late, recover }) => {
      const initial = room()
      let { groups } = initial
      const { first } = initial
      const mail = db.insertMessage({
        runId,
        from: wake === 'worker' ? `dispatch:${first}` : BOT_ITEM_MAIL_SENDER,
        to: `orca_session_id:${SESSION}`,
        subject: 'Worker done',
        type: wake === 'worker' ? 'worker_done' : 'status',
        ...(wake === 'items' ? { orcaAuthored: 'item-mail' as const } : {})
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads the session, operation and mail ids.
      reserveGroupMailTurn(groups, {
        sessionId: SESSION,
        operationId: 'op-report',
        body: {
          from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail.id }] } }
        }
      } as never)
      const wakeLine = groups.store.operationMessage('op-report')!
      for (let index = 0; index < gap; index += 1) {
        groups.store.append({
          id: `earlier-${index}`,
          groupId: 'room-1',
          author: { kind: 'owner' },
          text: 'Earlier post',
          createdAt: 9,
          turns: []
        })
      }
      groups.store.append({
        id: 'post-2',
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: 'And the notes',
        createdAt: 10,
        turns: [{ ...TURN, operationId: 'op-2' }]
      })
      const items: AgentJournalRenderItem[] = [
        {
          itemId: 'turn',
          revision: 1,
          sequence: 1,
          observedAt: 20,
          body: {
            kind: 'turn',
            turnId: 'turn',
            state: 'completed',
            userItemId: 'report',
            startedAt: 5,
            completedAt: 20,
            outcome: 'success'
          }
        },
        {
          itemId: 'report',
          revision: 1,
          sequence: 2,
          observedAt: 5,
          turnScope: { kind: 'turn', turnItemId: 'turn' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Worker done' }] }
        },
        {
          itemId: 'reply',
          revision: 1,
          sequence: 3,
          observedAt: 20,
          turnScope: { kind: 'turn', turnItemId: 'turn' },
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Reply B' }] }
        }
      ]
      const window = {
        snapshot: {
          items,
          submissions: [
            { clientMessageId: 'op-report', providerItemId: 'report', dispatchState: 'accepted' }
          ]
        }
      }
      if (late) {
        let current = groups.read('room-1')
        const refresh = () => {
          current = reduceBotGroupTranscript(current, {
            kind: 'recent',
            page: groups.read(
              'room-1',
              undefined,
              undefined,
              botGroupReplyRefresh(current, 'room-1', undefined)
            )
          })!
        }
        const delayed = Promise.withResolvers<typeof window>()
        journal.mockReturnValueOnce(delayed.promise)
        const completion = noteBotGroupMemberReply(groups.runtime, SESSION, 'turn')
        for (let index = 0; index < 42; index += 1) {
          groups.store.append({
            id: `later-${index}`,
            groupId: 'room-1',
            author: { kind: 'owner' },
            text: 'Later post',
            createdAt: 30,
            turns: []
          })
          refresh()
        }
        delayed.resolve(window)
        await completion
        refresh()
        const after = botGroupRoomTimeline(current.messages, current.replies)
        expect(
          after.findIndex((row) => row.kind === 'turn' && row.turn.operationId === 'op-report')
        ).toBe(after.findIndex((row) => row.kind === 'post' && row.message.id === 'post-2') + 1)
        const unchanged = groups.read(
          'room-1',
          undefined,
          undefined,
          botGroupReplyRefresh(current, 'room-1', undefined)
        )
        expect(unchanged.replies).toBeUndefined()
      } else if (recover) {
        const failedRead = new Error('Journal temporarily unavailable')
        journal.mockRejectedValueOnce(failedRead).mockRejectedValueOnce(failedRead)
        await expect(noteBotGroupMemberReply(groups.runtime, SESSION, 'turn')).rejects.toThrow(
          'Journal temporarily unavailable'
        )
        db.close()
        groups = open().groups
        journal.mockResolvedValueOnce(window)
        await resumeBotGroupReplies(groups, () => true)
        expect(groups.store.pendingReplyIntents(0)).toEqual([])
        expect(groups.store.operationMessage('op-report')?.turns[0]?.handedOff).toEqual([])
      } else {
        journal.mockResolvedValueOnce(window)
        await noteBotGroupMemberReply(groups.runtime, SESSION, 'turn')
      }
      expect(groups.store.listing()[0]?.latest?.text).toBe('Reply B')
      if (gap) {
        const current = groups.store.operationMessage('op-report')!
        groups.store.update({
          ...current,
          turns: current.turns.map((turn) => ({ ...turn, answer: 'x'.repeat(17_000) }))
        })
      }
      db.close()
      const { groups: reopened } = open()
      const page = reopened.read('room-1')
      if (gap) {
        expect(page.replies?.[0]?.turn.answer).toHaveLength(16_000)
      }
      const operations = (timeline: ReturnType<typeof botGroupRoomTimeline>) =>
        timeline.flatMap(botGroupRoomRowTurns).map(({ operationId }) => operationId)
      expect(operations(botGroupRoomTimeline(page.messages, page.replies))).toEqual(
        late ? [] : gap ? ['op-2', 'op-report'] : ['op-1', 'op-2', 'op-report']
      )
      const all = page.hasEarlier
        ? reduceBotGroupTranscript(page, {
            kind: 'earlier',
            page: reopened.read('room-1', page.messages[0]?.sequence)
          })!
        : page
      const timeline = botGroupRoomTimeline(all.messages, all.replies)
      expect(operations(timeline)).toEqual(['op-1', 'op-2', 'op-report'])
      const shownWake = timeline.find(
        (row) => row.kind === 'post' && row.message.id === wakeLine.id
      )
      expect(shownWake).toMatchObject({
        kind: 'post',
        message: { sequence: wakeLine.sequence, turns: [] }
      })
      expect(shownWake?.kind === 'post' && shownWake.message.rootRequestId).toBe(
        wake === 'worker' ? 'post-1' : undefined
      )
      if (recover) {
        const posted = reopened.store.operationMessage('op-report')!
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1)
        try {
          expect(reopened.store.reserveReplyOrder()).toBe(posted.postedReply!.reply + 1)
        } finally {
          clock.mockRestore()
        }
      }
    }
  )

  it('wake the member that started the worker, down the whole follow-up chain', () => {
    const { groups, first } = room()
    const second = start(first)
    const third = start(second)
    for (const id of [first, second, third]) {
      expect(narrowGroupMailBatch(groups, SESSION, [report(id)]).messages).toEqual([report(id)])
    }
  })

  it('still wake it after a restart, from the stored lineage', () => {
    const { first } = room()
    const third = start(start(first))
    db.close()
    const { groups } = open()
    expect(narrowGroupMailBatch(groups, SESSION, [report(third)]).messages).toEqual([report(third)])
  })

  it('serve the later request when a follow-up was started by a later turn', () => {
    const { groups, first } = room()
    groups.store.append({
      id: 'post-2',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'And the notes',
      createdAt: 1,
      turns: [{ ...TURN, operationId: 'op-2' }]
    })
    const second = start(first)
    groups.store.bindWorker(second, 'op-2')
    const member = groups.store.memberOf(SESSION)!.member
    expect(mailRoot(groups, 'room-1', member, report(start(second)))?.rootRequestId).toBe('post-2')
  })

  it('hold mail from a worker no room turn started, saying so once', () => {
    const { groups } = room()
    const stray = start()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (let pass = 0; pass < 3; pass++) {
      expect(narrowGroupMailBatch(groups, SESSION, [report(stray)])).toEqual({
        messages: [],
        ended: []
      })
    }
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('wake the member after a Stop, as a request of their own, as the own chat does', () => {
    const { groups, first } = room()
    const stop = (throughLine = 'post-1') => {
      const group = groups.store.get('room-1')
      const through = groups.store.message(throughLine)!.sequence
      groups.store.put({
        ...group,
        members: group.members.map((member) => ({ ...member, stoppedThroughSequence: through }))
      })
    }
    stop()
    const later = report(start(first))
    expect(narrowGroupMailBatch(groups, SESSION, [later])).toEqual({ messages: [later], ended: [] })
    const member = groups.store.memberOf(SESSION)!.member
    expect(mailRoot(groups, 'room-1', member, later)?.rootRequestId).toBe(`reports:${SESSION}`)
    // A report already queued on a line when the Stop came is that line's request, which it ended.
    const queued = report(first)
    groups.store.append({
      id: `mail:${SESSION}:${queued.id}`,
      groupId: 'room-1',
      author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
      text: 'Scout followed up',
      createdAt: 2,
      turns: [{ ...TURN, operationId: 'op-mail' }]
    })
    stop(`mail:${SESSION}:${queued.id}`)
    expect(narrowGroupMailBatch(groups, SESSION, [queued])).toEqual({
      messages: [],
      ended: [queued.id]
    })
  })

  it('after a Stop, start a request of their own that hand-offs and peer asks can serve', () => {
    const { groups, first } = room()
    const group = groups.store.get('room-1')
    const through = groups.store.message('post-1')!.sequence
    groups.store.put({
      ...group,
      members: [{ ...group.members[0]!, stoppedThroughSequence: through }]
    })
    const mail = db.insertMessage({
      runId,
      from: `dispatch:${start(first)}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'done after stop',
      type: 'worker_done'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId: 'op-report',
      body: {
        from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail.id }] } }
      }
    } as never)
    const line = groups.store.operationMessage('op-report')!
    expect(line).toMatchObject({ fromReports: true })
    expect(line.rootRequestId).toBeUndefined()
    expect(startsBotGroupRequest(line)).toBe(true)
    expect(groups.store.hasMailReplyWake(SESSION)).toBe(true)
    db.db
      .prepare(`UPDATE bot_group_messages
        SET record = json_remove(json_set(record, '$.turns[0].reply', 'Done'), '$.mailFollowUp')
        WHERE id = ?`)
      .run(line.id)
    expect(groups.store.hasMailReplyWake(SESSION)).toBe(false)
  })

  it("leave a bot's own chat mail untouched", () => {
    const { groups } = room()
    const mail = report(start())
    expect(narrowGroupMailBatch(groups, 'bot-chat-scout', [mail]).messages).toEqual([mail])
  })

  it('omits detached replies for older RPC readers and bounds reply count and UTF-8 bytes under 4 MiB', async () => {
    const { groups } = room()
    const seedDetachedReply = (
      index: number,
      afterSequence: number,
      frozenText?: string
    ): string => {
      const opId = `op-det-${index}`
      const msg = groups.store.append({
        id: `mail:${SESSION}:det-${index}`,
        groupId: 'room-1',
        author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
        text: 'Scout followed up',
        createdAt: index,
        mailFollowUp: true,
        turns: [
          {
            ...TURN,
            operationId: opId,
            reply: `Reply ${index}`,
            ...(frozenText
              ? {
                  frozenItems: [
                    {
                      itemId: `frozen-${index}`,
                      revision: 1,
                      sequence: 1,
                      observedAt: index,
                      body: {
                        kind: 'message',
                        role: 'assistant',
                        blocks: [{ type: 'text', text: frozenText }]
                      }
                    }
                  ]
                }
              : {})
          }
        ]
      })
      const order = { after: afterSequence, reply: groups.store.reserveReplyOrder() }
      groups.store.postReply(msg, opId, order)
      return opId
    }

    // Create 45 detached wakes in earlier history, then push them off the latest 40-message page.
    for (let i = 0; i < 45; i += 1) {
      groups.store.append({
        id: `mail-wake-${i}`,
        groupId: 'room-1',
        author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
        text: 'wake',
        createdAt: i,
        mailFollowUp: true,
        turns: [{ ...TURN, operationId: `op-wake-${i}`, reply: `done-${i}` }]
      })
    }
    for (let i = 0; i < 40; i += 1) {
      groups.store.append({
        id: `recent-${i}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: `Recent ${i}`,
        createdAt: 100 + i,
        turns: []
      })
    }
    const anchorSeq = groups.store.message('recent-39')!.sequence
    for (let i = 0; i < 45; i += 1) {
      const wakeMsg = groups.store.message(`mail-wake-${i}`)!
      groups.store.postReply(wakeMsg, `op-wake-${i}`, {
        after: anchorSeq,
        reply: groups.store.reserveReplyOrder()
      })
    }

    // Old RPC callers (no includeReplies / replyRefresh) skip detached replies and replyCursor.
    const rpcContext: Parameters<typeof handleBotGroupRead>[1] = {
      caller: { kind: 'paired-device', deviceId: 'dev-1' },
      runtime: groups.runtime
    }
    const legacyResult = await handleBotGroupRead({ groupId: 'room-1' }, rpcContext)
    expect(legacyResult.replies).toBeUndefined()
    expect(legacyResult.replyCursor).toBeUndefined()

    // Opt-in readers get at most 40 newest detached replies in chronological order.
    const modernResult = await handleBotGroupRead(
      { groupId: 'room-1', includeReplies: true },
      rpcContext
    )
    expect(modernResult.replies).toHaveLength(40)
    expect(modernResult.replies?.[0]?.turn.operationId).toBe('op-wake-5')
    expect(modernResult.replies?.at(-1)?.turn.operationId).toBe('op-wake-44')
    expect(modernResult.replyCursor).toBeGreaterThan(0)

    // Oversized frozenItems on detached replies are stripped to keep the payload safely under 4 MiB.
    const bigText = 'a'.repeat(1_200_000)
    const heavyAnchor = groups.store.append({
      id: 'heavy-anchor',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Anchor',
      createdAt: 500,
      turns: []
    }).sequence
    const heavyWakes = [0, 1, 2].map((i) => seedDetachedReply(i, heavyAnchor, bigText))
    for (let i = 0; i < 40; i += 1) {
      groups.store.append({
        id: `pad-${i}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: `Pad ${i}`,
        createdAt: 600 + i,
        turns: []
      })
    }
    const newestSeq = groups.store.message('pad-39')!.sequence
    db.db
      .prepare(
        'UPDATE bot_group_posted_replies SET after_sequence = ? WHERE operation_id IN (?, ?, ?)'
      )
      .run(newestSeq, ...heavyWakes)

    const capped = readBotGroup(groups, 'room-1')
    expect(Buffer.byteLength(JSON.stringify(capped), 'utf8')).toBeLessThan(3 * 1024 * 1024)
    expect(capped.replies?.map((r) => r.turn.operationId)).toEqual(heavyWakes)
    expect(capped.replies?.[0]?.turn.frozenItems).toBeUndefined()
    expect(capped.replies?.[2]?.turn.frozenItems).toBeDefined()

    // When even stripped replies would push the payload past the cap, older detached replies drop first.
    for (const opId of heavyWakes) {
      const wakeMsg = groups.store.operationMessage(opId)!
      groups.store.update({
        ...wakeMsg,
        turns: wakeMsg.turns.map(({ frozenItems: _f, ...turn }) => ({
          ...turn,
          answer: 'c'.repeat(15_000)
        }))
      })
    }
    const pageText = 'b'.repeat(78_000)
    for (let i = 0; i < 40; i += 1) {
      groups.store.append({
        id: `full-${i}`,
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: pageText,
        createdAt: 700 + i,
        turns: []
      })
    }
    const fullSeq = groups.store.message('full-39')!.sequence
    db.db
      .prepare(
        'UPDATE bot_group_posted_replies SET after_sequence = ? WHERE operation_id IN (?, ?, ?)'
      )
      .run(fullSeq, ...heavyWakes)
    const trimmed = readBotGroup(groups, 'room-1')
    expect(Buffer.byteLength(JSON.stringify(trimmed), 'utf8')).toBeLessThanOrEqual(3 * 1024 * 1024)
    expect(trimmed.replies?.map((r) => r.turn.operationId)).toEqual(['op-det-2'])
  })
})
