import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { botGroupCompletedReply, type BotGroupMessage } from '../../shared/bots/bot-group'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import {
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type ReadRoom
} from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal }),
    sendAnswer: async () => ({ kind: 'accepted' })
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

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-quiet-wake-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      assertEnabled: () => {},
      list: () => [
        { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
        { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
      ]
    },
    notifyBotGroupsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads and settlement use only these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  groups.store.put({
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-writer' }
    ],
    replyMode: { kind: 'all' }
  })
  groups.store.append({
    id: 'post-1',
    groupId: 'room-1',
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: []
  })
  return { groups, db, directory }
}

function readRoom(runtime: OrcaRuntimeService, options: Record<string, unknown>) {
  const rpc = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')!
  return rpc.handler(rpc.params.parse({ groupId: 'room-1', ...options }), {
    runtime,
    caller: { kind: 'paired-device', deviceId: 'phone' },
    clientKind: 'mobile'
  })
}

it('publishes final room prose and preserves replies placed at a quiet item wake', async () => {
  const { groups, db, directory } = room()
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const { store } = groups
  const group = store.get('room-1')
  const wake = (id: string, createdAt: number) =>
    store.append({
      id: `mail:${id}`,
      groupId: group.id,
      author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
      text: 'Item changed',
      createdAt,
      fromItems: true,
      mailFollowUp: true,
      turns: [{ ...TURN, operationId: id, mailbox: true }]
    })
  const say = (text: string): AgentJournalItemBody => ({
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }]
  })
  const readTool: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Read',
    input: {},
    state: 'completed'
  }
  const writeTool: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'orca bot item comment item-1 updated' },
    state: 'completed'
  }
  const settle = async (
    { turns: [turn] }: BotGroupMessage,
    outcome: 'success' | 'failure',
    ...steps: AgentJournalItemBody[]
  ) => {
    const id = turn!.operationId
    const bodies: AgentJournalItemBody[] = [
      {
        kind: 'turn',
        state: 'completed',
        turnId: id,
        userItemId: `${id}-1`,
        completedAt: 20,
        outcome
      },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Item changed' }] },
      ...steps
    ]
    const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
      itemId: sequence === 0 ? id : `${id}-${sequence}`,
      revision: 1,
      sequence,
      observedAt: 20,
      turnScope: { kind: 'turn', turnItemId: id },
      body
    }))
    const snapshot = {
      items,
      submissions: [journalSubmission({ clientMessageId: id, providerItemId: `${id}-1` })]
    }
    journal.mockResolvedValueOnce({ snapshot })
    await noteBotGroupMemberReply(groups.runtime, SESSION, id)
    return snapshot
  }
  const answer = wake('answer', 5)
  const quiet = wake('quiet', 10)
  const snapshot = await settle(
    answer,
    'success',
    say('@Writer let me check'),
    readTool,
    say('Done.')
  )
  expect(botGroupCompletedReply(indexFrozenBotGroupJournal(snapshot)('answer'))?.full).toBe('Done.')
  const failed = wake('failed', 21)
  await settle(failed, 'failure', say('Partial answer'))
  const receipt = wake('receipt', 22)
  await settle(receipt, 'success', writeTool, readTool, say('NO_REPLY'))
  const toolOnly = wake('tool-only', 23)
  await settle(toolOnly, 'success', say('Looking'), readTool)
  expect([failed, receipt, toolOnly].map(({ id }) => store.message(id)?.turns[0]?.reply)).toEqual([
    null,
    null,
    null
  ])

  const read: ReadRoom = (query) => readRoom(groups.runtime, query)
  const before = await readBotGroupTranscript(read, null)
  expect(botGroupRoomTimeline(before.messages, before.replies).map(({ id }) => id)).toEqual([
    'post-1',
    'mail:answer',
    'mail:quiet',
    'reply:answer',
    'mail:failed',
    'mail:receipt',
    'mail:tool-only'
  ])
  for (let i = 0; i < 37; i += 1) {
    store.append({
      id: `later-${i}`,
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Later post',
      createdAt: 30 + i,
      turns: []
    })
  }
  const notices: unknown[] = []
  vi.spyOn(groups.runtime, 'notifyBotGroupsChanged').mockImplementation((ids) => {
    notices.push([ids, db.db.isTransaction, store.message(quiet.id)?.turns[0]?.reply])
  })
  await settle(quiet, 'success', readTool, say('NO_REPLY'))
  expect(notices).toEqual([[[group.id], false, '']])
  expect(store.listing()[0]?.latest?.text).toBe('Done.')
  const page = await readBotGroupTranscript(read, before)
  const refreshed = reduceBotGroupTranscript(before, { kind: 'recent', page })!
  const anchor = refreshed.messages.find(({ id }) => id === quiet.id)!
  expect(anchor.turns[0]?.reply).toBe('')
  expect(refreshed.replies?.map(({ turn }) => turn.reply)).toEqual(['Done.'])
  expect(botGroupRoomTimeline([anchor], refreshed.replies).map(({ id }) => id)).toEqual([
    'reply:answer'
  ])
  expect(
    botGroupRoomTimeline(refreshed.messages, refreshed.replies)
      .slice(0, 6)
      .map(({ id }) => id)
  ).toEqual([
    'post-1',
    'mail:answer',
    'reply:answer',
    'mail:failed',
    'mail:receipt',
    'mail:tool-only'
  ])
})
