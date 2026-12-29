import { expect, it } from 'vitest'
import { NO_HOME_CHAT_ID, type BotChatHostTree } from '../../shared/bots/chat-tree/bot-chat-tree-model'
import { OWNER_UNMADE_HOME_ID } from '../../shared/bots/chat-tree/bot-chat-tree-homes'
import { botChatTreeForViewer } from './chat-tree/bot-chat-tree-viewer'
import { workerLaunchSelections } from '../runtime/orchestration/workers/launch/worker-launch-observation'
import { BotChatTreeReadSchema } from '../../shared/bots/chat-tree/bot-chat-tree-schema'
import { workerHistory } from '../../shared/bots/bot-worker-history-view'

it('does not count host-admitted or legacy observed settings as provider-reported', () => {
  const selections = workerLaunchSelections(
    JSON.stringify({ runtime: { source: 'admitted', model: 'admitted-model', effort: 'high' } })
  )
  const finished = [
    { ...selections, observedModel: 'legacy-unverified', observedEffort: 'low' },
    { ...selections, providerReportedModel: 'confirmed-model' },
    { ...selections, providerReportedEffort: 'medium' }
  ].map((fields, i) => ({
    key: String(i),
    dispatchId: String(i),
    title: 'Task',
    state: 'done',
    startedAt: 1,
    settledAt: 2,
    attempt: { taskId: String(i), outcome: 'completed', ...fields }
  }))
  const read = BotChatTreeReadSchema.parse({
    chats: [
      {
        chatId: 'chat',
        title: 'Chat',
        origin: 'home',
        live: 'idle',
        lastActiveAt: 2,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished,
        finishedTotal: finished.length,
        failedTotal: 0
      }
    ],
    workspaceChats: {}
  })
  const history = workerHistory(read.chats, { kind: 'everyone' }, 0)
  expect(history.completed).toBe(3)
  expect(history.split).toEqual([
    [undefined, 2],
    ['confirmed-model', 1]
  ])
  expect(history.tasks.map(({ last }) => last.attempt)).toEqual([
    { taskId: '0', outcome: 'completed', admittedModel: 'admitted-model', admittedEffort: 'high' },
    {
      taskId: '1',
      outcome: 'completed',
      admittedModel: 'admitted-model',
      admittedEffort: 'high',
      providerReportedModel: 'confirmed-model'
    },
    {
      taskId: '2',
      outcome: 'completed',
      admittedModel: 'admitted-model',
      admittedEffort: 'high',
      providerReportedEffort: 'medium'
    }
  ])
})

it('keeps host failure diagnostics out of both shared worker history views', () => {
  const owner = { bot: {}, person: 'owner' as const }
  const viewerAlice = { bot: {}, person: { accountId: 'alice' } }
  const summary = 'Synthetic owner diagnostic sentinel'
  const worker = {
    key: 'worker:dispatch',
    dispatchId: 'dispatch',
    title: 'Failed worker',
    state: 'failed' as const,
    startedAt: 1,
    settledAt: 2,
    neverStarted: true as const,
    attempt: { taskId: 'task', outcome: 'failed' as const, admittedModel: 'model' }
  }
  const history: BotChatHostTree = {
    workspaceChats: {},
    chats: [
      {
        chatId: 'side',
        title: 'Side',
        origin: 'side',
        live: 'idle',
        lastActiveAt: 2,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [{ ...worker, summary }],
        finishedTotal: 1,
        failedTotal: 1
      }
    ]
  }
  const read = (viewer: Parameters<typeof botChatTreeForViewer>[1], workerHistory = true) =>
    botChatTreeForViewer(history, viewer, { page: true, workerHistory })

  expect(read(owner).chats[0].finished).toEqual([{ ...worker, summary }])
  for (const teammate of [viewerAlice, { ...owner, teammateReads: true as const }]) {
    const result = read(teammate)
    expect(JSON.stringify(result)).not.toContain(summary)
    expect(result.chats[0]).toMatchObject({
      finished: [worker],
      finishedTotal: 1,
      failedTotal: 1
    })
  }
  expect(read(viewerAlice, false).chats[0].finished[0].summary).toBe(summary)
})

it.each(['empty', 'failed', 'completed'] as const)(
  'projects an unmade owner Home with %s history correctly for both share modes',
  (outcome) => {
    const summary = 'Synthetic owner-only diagnostic'
    const worker = {
      key: 'worker:fallback',
      dispatchId: 'fallback',
      title: 'Fallback worker',
      state: outcome === 'failed' ? ('failed' as const) : ('done' as const),
      startedAt: 1,
      settledAt: 2,
      attempt: {
        taskId: 'fallback',
        outcome: outcome === 'failed' ? ('failed' as const) : ('completed' as const)
      }
    }
    const failed = outcome === 'failed'
    const finished = outcome === 'empty' ? [] : [{ ...worker, ...(failed ? { summary } : {}) }]
    const tree: BotChatHostTree = {
      workspaceChats: {},
      chats: [
        {
          chatId: NO_HOME_CHAT_ID,
          whoseHome: 'owner',
          title: 'Home',
          origin: 'home',
          live: 'idle',
          lastActiveAt: 2,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished,
          finishedTotal: finished.length,
          failedTotal: Number(failed)
        }
      ]
    }
    const member = { bot: {}, person: { accountId: 'alice' } }
    const asOwner = { bot: {}, person: 'owner' as const, teammateReads: true as const }
    const options = { page: false, workerHistory: true }
    const project = (viewer: typeof member | typeof asOwner, history = true) =>
      botChatTreeForViewer(tree, viewer, { ...options, workerHistory: history })
    const ordinary = project(member, false)
    expect(ordinary.chats.some((chat) => chat.chatId === OWNER_UNMADE_HOME_ID)).toBe(false)
    for (const [viewer, ownerHomeId] of [
      [member, OWNER_UNMADE_HOME_ID],
      [asOwner, NO_HOME_CHAT_ID]
    ] as const) {
      const result = project(viewer)
      const home = result.chats.find(({ chatId }) => chatId === ownerHomeId)
      expect(JSON.stringify(result)).not.toContain(summary)
      if (outcome === 'empty' && viewer === member) {
        expect(home).toBeUndefined()
      } else {
        expect(home).toMatchObject({
          finished: outcome === 'empty' ? [] : [worker],
          finishedTotal: finished.length,
          failedTotal: Number(failed)
        })
      }
      expect(workerHistory(result.chats, { kind: 'everyone' }, 0).completed).toBe(
        Number(outcome === 'completed')
      )
    }
  }
)

it('parses history together with the upstream host-scoped workspace map and channel origins', () => {
  const origins = ['discord', 'telegram', 'lark', 'imessage']
  const read = BotChatTreeReadSchema.parse({
    workerHistory: true,
    workspaceChats: { local: 'discord' },
    workspaceChatsByHost: { 'runtime:paired:remote': 'telegram' },
    chats: origins.map((origin) => ({
      chatId: origin,
      title: origin,
      origin,
      live: 'idle',
      lastActiveAt: 2,
      unread: false,
      closed: false,
      running: [],
      runningTotal: 0,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0
    }))
  })

  expect(read.workerHistory).toBe(true)
  expect(read.workspaceChats).toEqual({ local: 'discord' })
  expect(read.workspaceChatsByHost).toEqual({ 'runtime:paired:remote': 'telegram' })
  expect(read.chats.map(({ origin }) => origin)).toEqual(origins)
})
