import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import {
  readBotGroupTranscript,
  type BotGroupTranscript
} from '../../shared/bots/bot-group-transcript'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { mailRoot } from './bot-group-mail-root'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups } from './bot-group-runtime'
import { noteBotGroupMemberReply } from './bot-group-latest'

const { journal } = vi.hoisted(() => ({ journal: vi.fn() }))
vi.mock('node:timers/promises', async (load) => {
  const timers = await load<typeof Timers>()
  return {
    ...timers,
    setTimeout: (ms: number, value: undefined, options: { ref: boolean }) =>
      timers.setTimeout(ms, value, options)
  }
})
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent: async () => true })
  })
}))

const SESSION = 'bot-group-member-scout'
const WRITER = 'bot-group-member-writer'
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
    assertEnabled: () => {},
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = { getOrchestrationDb: () => db, bots, notifyBotGroupsChanged: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and recovery only use the runtime ports above.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { store: groups.store, groups }
}

async function read(): Promise<BotGroupTranscript> {
  return readBotGroupTranscript(async (query) => {
    const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
    return rpc.handler(rpc.params.parse({ groupId: 'room-1', ...query }), {
      runtime: groups.runtime,
      caller: { kind: 'paired-device', deviceId: 'phone' },
      clientKind: 'mobile'
    })
  }, null)
}

let groups: ReturnType<typeof open>['groups']

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-room-peer-wake-'))
  groups = open().groups
  const group: BotGroup = {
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
  }
  groups.store.put(group)
  groups.store.append({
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
})

afterEach(() => {
  journal.mockReset()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

/** The asker's question to Writer, and Writer's answer that wakes the asker. */
function askAndAnswer() {
  const { store } = groups
  const root = store.message('post-1')!
  store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Asked Writer' }] })
  const ask = db.insertMessage({
    runId,
    id: 'msg-ask',
    from: `orca_session_id:${SESSION}`,
    to: `orca_session_id:${WRITER}`,
    subject: 'Which release?',
    type: 'question',
    threadId: 'thread-order'
  })
  db.db
    .prepare(
      `INSERT INTO bot_requests(message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
       VALUES (?, ?, 'bot-0', 'bot-1', 'question', 1, ?)`
    )
    .run(
      ask.id,
      ask.id,
      JSON.stringify({
        fromBotId: 'bot-0',
        group: {
          id: 'room-1',
          rootRequestId: root.id,
          rootSequence: root.sequence,
          sourceSessionId: SESSION,
          targetSessionId: WRITER
        }
      })
    )
  groups.store.bindPeerMail(ask.id, 'op-1')
  return db.insertMessage({
    runId,
    id: 'msg-answer',
    from: `orca_session_id:${WRITER}`,
    to: `orca_session_id:${SESSION}`,
    subject: 'Re: Which release?',
    type: 'question',
    threadId: ask.thread_id ?? ask.id,
    replyTo: ask.id
  })
}

it('posts the final message of a turn a peer reply woke in the room', async () => {
  const answer = askAndAnswer()
  reserveGroupMailTurn(groups, {
    sessionId: SESSION,
    operationId: 'op-woken',
    body: {
      from: { orchestration: { message: 'mail-notice', messages: [{ messageId: answer.id }] } }
    }
  } as never)
  expect(groups.store.operationMessage('op-woken')?.mailFollowUp).toBe(true)
  journal.mockResolvedValueOnce({
    snapshot: {
      items: [
        {
          itemId: 'turn',
          revision: 1,
          sequence: 1,
          observedAt: 20,
          body: {
            kind: 'turn',
            turnId: 'provider-turn',
            state: 'completed',
            userItemId: 'asked',
            completedAt: 20,
            outcome: 'success'
          }
        },
        {
          itemId: 'asked',
          revision: 1,
          sequence: 2,
          observedAt: 5,
          turnScope: { kind: 'turn', turnItemId: 'turn' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Writer wrote' }] }
        },
        {
          itemId: 'final',
          revision: 1,
          sequence: 3,
          observedAt: 20,
          turnScope: { kind: 'turn', turnItemId: 'turn' },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'Writer says v2.' }]
          }
        }
      ],
      submissions: [
        {
          clientMessageId: 'op-woken',
          providerItemId: 'asked',
          dispatchState: 'accepted',
          answeredInTurn: { turnItemId: 'turn', via: 'start' }
        }
      ]
    }
  })
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'provider-turn')
  const page = await read()
  const timeline = botGroupRoomTimeline(page.messages, page.replies)
  expect(timeline.find((row) => row.detached)?.turns[0]?.reply).toBe('Writer says v2.')
})

it("keeps an asker's turn on a worker's report a follow-up, not a post of its own", () => {
  const { store } = groups
  const first = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'w',
    taskRunId: runId,
    startOptions: {}
  }).dispatch.id
  store.bindWorker(first, 'op-1')
  const reportRow = db.insertMessage({
    runId,
    from: `dispatch:${first}`,
    to: `orca_session_id:${SESSION}`,
    subject: 'Done',
    type: 'worker_done'
  })
  const member = store.memberOf(SESSION)!.member
  expect(mailRoot(groups, 'room-1', member, reportRow)?.rootRequestId).toBe('post-1')
  reserveGroupMailTurn(groups, {
    sessionId: SESSION,
    operationId: 'op-report',
    body: {
      from: { orchestration: { message: 'mail-notice', messages: [{ messageId: reportRow.id }] } }
    }
  } as never)
  const line = store.operationMessage('op-report')!
  expect(line.rootRequestId).toBe('post-1')
  expect(line.mailFollowUp).toBe(true)
})
