import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply } from './bot-group-latest'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent: async () => true })
  })
}))

const SESSION = 'bot-group-member-scout'
const WRITER = 'bot-group-member-writer'
const TURN = { botId: 'bot-0', botName: 'Scout', avatar: null, agent: 'claude' } as const

const directory = mkdtempSync(join(tmpdir(), 'orca-room-peer-reply-'))
const db = new OrchestrationDb(join(directory, 'orchestration.db'))
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it("posts the asker's answer to a peer's reply after owner posts made while it waited", async () => {
  const bots = {
    assertEnabled: () => {},
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = { getOrchestrationDb: () => db, bots, notifyBotGroupsChanged: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and reply settling only use the runtime ports above.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  store.put({
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: WRITER }
    ],
    replyMode: { kind: 'all' }
  })
  const root = store.append({
    id: 'post-1',
    groupId: 'room-1',
    author: { kind: 'owner' },
    text: 'Scrape the library',
    createdAt: 0,
    turns: [{ ...TURN, sessionId: SESSION, operationId: 'op-1', reply: 'Asking Writer' }]
  })
  store.append({
    id: 'later-post',
    groupId: 'room-1',
    author: { kind: 'owner' },
    text: 'How is it going?',
    createdAt: 1,
    turns: []
  })
  const runId = db.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const mail = db.insertMessage({
    runId,
    from: `orca_session_id:${WRITER}`,
    to: `orca_session_id:${SESSION}`,
    subject: 'Re: scrape'
  })
  const scope = {
    id: 'room-1',
    rootRequestId: root.id,
    rootSequence: root.sequence,
    sourceSessionId: SESSION,
    targetSessionId: WRITER
  }
  db.db
    .prepare(`INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
      VALUES (?, ?, 'bot-0', 'bot-1', 'question', 1, ?)`)
    .run(mail.id, root.id, JSON.stringify({ group: scope }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
  reserveGroupMailTurn(groups, {
    sessionId: SESSION,
    operationId: 'op-read',
    body: {
      from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail.id }] } }
    }
  } as never)
  const line = store.operationMessage('op-read')!
  expect(line.answeredBy?.name).toBe('Writer')
  const endedAt = line.createdAt + 1_000
  const text = 'Done: 144 of 233 scraped.'
  const item = (itemId: string, sequence: number, body: object) => ({
    itemId,
    revision: 1,
    sequence,
    observedAt: endedAt,
    ...(itemId === 'turn' ? {} : { turnScope: { kind: 'turn', turnItemId: 'turn' } }),
    body
  })
  journal.mockResolvedValueOnce({
    snapshot: {
      items: [
        item('turn', 1, {
          kind: 'turn',
          turnId: 'turn',
          state: 'completed',
          userItemId: 'notice',
          startedAt: line.createdAt,
          completedAt: endedAt,
          outcome: 'success'
        }),
        item('notice', 2, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'mail' }]
        }),
        item('answer', 3, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] })
      ],
      submissions: [
        { clientMessageId: 'op-read', providerItemId: 'notice', dispatchState: 'accepted' }
      ]
    }
  })
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'turn')

  const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
  const read = (query: Record<string, unknown>) =>
    rpc.handler(rpc.params.parse({ groupId: 'room-1', ...query }), {
      runtime: groups.runtime,
      caller: { kind: 'paired-device', deviceId: 'phone' },
      clientKind: 'mobile'
    })
  const page = await readBotGroupTranscript(read, null)
  const timeline = botGroupRoomTimeline(page.messages, page.replies)
  // The notice stays with the request it continues; the answer lands after the newer post.
  expect(timeline.map((row) => (row.detached ? row.turns[0]?.reply : row.id))).toEqual([
    'post-1',
    line.id,
    'later-post',
    text
  ])
})
