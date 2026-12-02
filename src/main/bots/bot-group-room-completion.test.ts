import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalResolution,
  AgentJournalSnapshot,
  AgentJournalTurnItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupContext,
  indexBotGroupJournal,
  type BotGroup,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { botGroupQuietItemWake } from '../../shared/bots/bot-group-turn-presentation'
import { backgroundTaskJournalBody } from '../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import SyncDatabase from '../sqlite/sync-database'
import { completedGroupReplies } from './bot-group-completed-replies'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { BotGroupStore } from './bot-group-store'
import { subagentJournalBody } from '../native-chat/agent-session-journal/item-lifecycle/journal-subagent-item'

const boundary = vi.hoisted(() => ({
  journalWindow: vi.fn(),
  groups: vi.fn()
}))

vi.mock('./bot-chat-session', () => ({
  requireStructuredHost: () => ({
    journalReads: () => ({ operationWindow: boundary.journalWindow })
  })
}))
vi.mock('./bot-group-runtime', () => ({ runtimeBotGroups: boundary.groups }))
vi.mock('./bot-group-delivery', () => ({ deliverTurn: async () => {} }))

const scout: BotGroupTurn = {
  operationId: 'owner-op',
  botId: 'scout',
  botName: 'Scout',
  avatar: null,
  agent: 'codex',
  sessionId: 'bot-group-member-scout'
}
const quill = { botId: 'quill', sessionId: 'bot-group-member-quill' }
const room: BotGroup = {
  id: 'room',
  name: 'Release',
  hostId: 'local',
  folder: '/work/release',
  folderWorkspaceId: 'folder:release',
  revision: 1,
  createdAt: 1,
  members: [scout, quill],
  replyMode: { kind: 'mentions' }
}

const turn: AgentJournalTurnItem = {
  kind: 'turn',
  turnId: 'provider-turn',
  state: 'completed',
  outcome: 'success',
  startedAt: 10,
  completedAt: 12
}
const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const tool: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: { file_path: 'README.md' },
  state: 'completed'
}

function journal(
  operationId: string,
  lifecycle: AgentJournalTurnItem,
  ...rows: AgentJournalItemBody[]
): Pick<AgentJournalSnapshot, 'items' | 'submissions'> {
  const userItemId = agentJournalSubmissionKey(operationId)
  const prompt: AgentJournalItemBody = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Check the docs' }]
  }
  return {
    items: [{ ...lifecycle, userItemId }, prompt, ...rows].map((body, sequence) => ({
      body,
      sequence,
      itemId: sequence === 1 ? userItemId : `item-${sequence}`,
      turnScope: { kind: 'turn', turnItemId: 'item-0' },
      observedAt: sequence + 1,
      revision: 1
    })),
    submissions: [
      {
        clientMessageId: operationId,
        dispatchState: 'accepted',
        fence: 1,
        payloadFingerprint: operationId,
        providerItemId: null,
        reason: null,
        submittedAt: 1,
        resolvedAt: 2
      }
    ]
  }
}

let db: SyncDatabase | undefined
afterEach(() => db?.close())

function openRoom() {
  db = new SyncDatabase(':memory:')
  const store = new BotGroupStore(db)
  store.put(room)
  const runtime = {
    bots: {
      list: () => [
        { id: scout.botId, name: scout.botName, agent: scout.agent, avatar: null },
        { id: quill.botId, name: 'Quill', agent: 'codex', avatar: null }
      ]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the bot list crosses the runtime boundary.
  const hostRuntime = runtime as unknown as OrcaRuntimeService
  const groups = { store, runtime: hostRuntime, changed: () => {}, queues: new Map() }
  boundary.groups.mockReturnValue(groups)
  return { store, groups, hostRuntime }
}

it.each([
  { final: 'The docs are current.', woken: [] },
  { final: 'The docs are current, @Quill.', woken: ['quill'] }
])('publishes "$final" to room history, the sidebar and mentions', async ({ final, woken }) => {
  const { store, groups, hostRuntime } = openRoom()
  store.append({
    id: 'owner-post',
    groupId: room.id,
    author: { kind: 'owner' },
    text: 'Check the docs',
    createdAt: 1,
    turns: [scout]
  })
  boundary.journalWindow.mockResolvedValue({
    snapshot: journal(
      scout.operationId,
      turn,
      say('I might ask @Quill after I check.'),
      tool,
      say(final),
      say('NO_REPLY')
    )
  })

  await noteBotGroupMemberReply(hostRuntime, scout.sessionId, turn.turnId)
  await noteBotGroupMemberReply(hostRuntime, scout.sessionId, turn.turnId)

  expect(store.listing()[0]?.latest?.text).toBe(final)
  const original = store.message('owner-post')!
  expect(original.turns[0]?.reply).toBe(final)
  expect(
    store
      .messages(room.id, 10)
      .filter((post) => post.mentioned)
      .map((post) => post.turns[0]?.botId)
  ).toEqual(woken)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the completed reply read uses the room store and the stubbed journal boundary.
  const completed = await completedGroupReplies(
    groups as Parameters<typeof completedGroupReplies>[0],
    [original]
  )
  expect(JSON.parse(botGroupContext([original], completed, quill))).toEqual([
    { author: { kind: 'owner' }, text: 'Check the docs' },
    { author: { kind: 'bot', id: 'scout', name: 'Scout' }, text: final }
  ])
})

it('keeps a quiet item wake in storage while hiding its timeline post after success', async () => {
  const { store, hostRuntime } = openRoom()
  const wake = store.append({
    id: 'wake',
    groupId: room.id,
    author: { kind: 'bot', id: scout.botId, name: scout.botName },
    fromItems: true,
    text: 'Scout read a change to its items',
    createdAt: 2,
    turns: [{ ...scout, mailbox: true }]
  })
  const snapshot = journal(
    scout.operationId,
    turn,
    say('I will check @Quill.'),
    tool,
    say('NO_REPLY')
  )
  boundary.journalWindow.mockResolvedValue({ snapshot })
  await noteBotGroupMemberReply(hostRuntime, scout.sessionId, turn.turnId)

  const saved = store.message(wake.id)!
  expect(saved.turns[0]?.reply).toBeNull()
  expect(store.listing()[0]?.latest).toBeUndefined()
  expect(store.messages(room.id, 10)).toHaveLength(1)
  const read = (data: ReturnType<typeof journal>) => {
    return new Map([[scout.sessionId, { groupTurnItems: indexBotGroupJournal(data) }]])
  }
  expect(botGroupQuietItemWake(saved, read(snapshot))).toBe(true)
  const reopened = new BotGroupStore(db!).message(wake.id)!
  expect(reopened.turns[0]?.workerDispatchIds ?? []).toEqual([])
  expect(botGroupQuietItemWake(reopened, read(snapshot))).toBe(true)
  expect(
    botGroupQuietItemWake(
      reopened,
      read(
        journal(
          scout.operationId,
          turn,
          { kind: 'status', text: 'Item status checked' },
          say('NO_REPLY')
        )
      )
    )
  ).toBe(true)
  expect(botGroupQuietItemWake(reopened, new Map())).toBe(false)
  expect(
    botGroupQuietItemWake(
      { ...reopened, requester: { id: 'quill', name: 'Quill' } },
      read(snapshot)
    )
  ).toBe(false)
  expect(botGroupQuietItemWake({ ...reopened, fromItems: undefined }, read(snapshot))).toBe(false)
  expect(
    botGroupQuietItemWake(
      reopened,
      read(journal(scout.operationId, { ...turn, state: 'running' }, say('NO_REPLY')))
    )
  ).toBe(false)
  expect(
    botGroupQuietItemWake(
      reopened,
      read(journal(scout.operationId, { ...turn, outcome: 'failure' }, say('NO_REPLY')))
    )
  ).toBe(false)
  expect(
    botGroupQuietItemWake(
      reopened,
      read(journal(scout.operationId, turn, say('Updated it. NO_REPLY')))
    )
  ).toBe(false)
  const resolution: AgentJournalResolution = {
    state: 'resolved',
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: 3
  }
  const child = { id: 'native-child', label: 'Check docs', state: 'completed' } as const
  const kept: AgentJournalItemBody[] = [
    backgroundTaskJournalBody({
      type: 'background-task',
      taskId: 'native-task',
      kind: 'command',
      label: 'Check links',
      state: 'blocked',
      error: 'The link checker could not start.'
    }),
    subagentJournalBody({ ...child, type: 'subagent', groupId: 'native-group' }),
    {
      kind: 'message',
      role: 'system',
      blocks: [{ type: 'subagent-group', groupId: 'native-group', agents: [child] }]
    },
    {
      kind: 'bot-item-note',
      noteId: 'note',
      by: 'bot',
      entries: [{ uid: 'item', number: 1, title: 'Docs', status: 'planned', event: 'made' }]
    },
    {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'orca bot item comment 1 --text done' },
      state: 'completed'
    },
    { kind: 'status', tone: 'error', text: 'Provider request failed' },
    { kind: 'tool-call', name: 'Read', input: {}, state: 'failed' },
    { kind: 'question', question: 'Which document?', options: [], resolution },
    { kind: 'approval', title: 'Allow this command?', detail: null, options: [], resolution },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'image-ref', path: '/synthetic.png' }]
    }
  ]
  for (const output of kept) {
    expect(
      botGroupQuietItemWake(
        reopened,
        read(journal(scout.operationId, turn, output, say('NO_REPLY')))
      )
    ).toBe(false)
  }

  const startedWorker = {
    ...reopened,
    turns: [{ ...scout, workerDispatchIds: ['worker'] }]
  }
  expect(botGroupQuietItemWake(startedWorker, read(snapshot))).toBe(false)
  const worker: AgentJournalRenderItem = {
    itemId: 'late-worker-card',
    sequence: 10,
    observedAt: 10,
    revision: 1,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'agent-start',
      dispatchId: 'worker',
      task: 'Review the docs',
      worker: {
        name: 'Quill',
        party: { address: 'dispatch:worker', orcaSessionId: null, terminalHandle: null }
      }
    }
  }
  const withWorker = indexBotGroupJournal({ ...snapshot, items: [...snapshot.items, worker] })
  expect(withWorker(scout.operationId, ['worker']).at(-1)).toBe(worker)
})
