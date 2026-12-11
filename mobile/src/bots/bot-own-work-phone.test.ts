// The phone counts only its reader's own work: Home rows of other people's chats and workers leave
// its line, a worker's change re-reads whose work is whose, and a failed re-read keeps the last answer.
import { expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { botsChangeScopeOf } from '../worktree/execution-hosts/host-worktree-refresh'
import { homeBotOwnWorkQuery } from '../home/bots/home-bot-own-work-query'
import { mobileBotRowLine } from './mobile-bot-row-line'
import { isOthersAsk } from './items/phone-ask-owner'
import { botOthersWorkScope } from '../../../src/shared/bots/bot-others-work'
import type { BotChatTreeChat } from '../../../src/shared/bots/bot-chat-tree'
import { hostConnectionEpoch } from '../query/host-status-query'
import type { HostQueryTarget } from '../query/host-query-key'

// The host list's own target and input (host-list-queries), whose module loads React Native.
const HOST_LIST_TARGET: HostQueryTarget = { exec: 'local' }
const NO_HOST_LIST_INPUT = {}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a translator returning each fallback with its count, all the line's text reads.
const t = ((_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace('{{count}}', String(values?.count ?? ''))) as Parameters<
  typeof mobileBotRowLine
>[3]

it('leaves another person’s working chat in the Home out of the row’s line', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a host row with the fields the line reads.
  const hers = {
    paneKey: 'pane-hers',
    state: 'working',
    updatedAt: 1
  } as unknown as RuntimeWorktreeAgentRow
  const bot = {
    paused: false,
    line: { chatSessionId: null, links: [], waits: [] }
  }
  expect(mobileBotRowLine(bot, [hers], 2, t)).toEqual({ kind: 'workingElsewhere', count: 1 })
  const othersWork = {
    chatIds: ['hers'],
    paneKeys: ['pane-hers'],
    dispatchIds: [],
    workspaces: [],
    automationIds: []
  }
  expect(mobileBotRowLine({ ...bot, othersWork }, [hers], 2, t)).toBeNull()
})

it('carries the previewed side chat pane on its activity line, so a tap opens that chat', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a host row with the fields the line reads.
  const side = {
    paneKey: 'pane-side',
    state: 'working',
    updatedAt: 7,
    stateStartedAt: 7,
    lastAssistantMessage: 'Shipped it'
  } as unknown as RuntimeWorktreeAgentRow
  const bot = {
    paused: false,
    line: {
      chatSessionId: 'home-session',
      links: [],
      waits: [],
      chats: [{ paneKey: 'pane-side', title: 'Side chat' }]
    }
  }
  expect(mobileBotRowLine(bot, [side], 10, t)).toEqual({
    kind: 'activity',
    place: { source: null, label: 'Side chat' },
    text: 'Shipped it',
    at: 7,
    paneKey: 'pane-side'
  })
})

it('re-reads whose work is whose on a worker-only change, without the thread links', () => {
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['workers'] })).toBe('host-own-work')
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['chats'] })).toBe('host-threads')
  expect(botsChangeScopeOf({ type: 'botsChanged', kinds: ['status'] })).toBe('host')
  expect(
    homeBotOwnWorkQuery.signal?.matches?.(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a botsChanged event with only the field the matcher reads.
      { type: 'botsChanged', kinds: ['workers'] } as never,
      HOST_LIST_TARGET
    )
  ).toBe(true)
})

it('keeps the last answer on the same connection when a re-read fails', async () => {
  const client = createFakeRpcClient()
  const previous = { chats: {}, othersWork: {}, epoch: hostConnectionEpoch(client) }
  const read = homeBotOwnWorkQuery.fetch!(client, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, previous, {
    live: false,
    previousFromStore: false,
    hostId: 'host-1'
  })
  client.requests[0]?.reject(new Error('lost'))
  expect(await read).toBe(previous)
})

it('lists another person’s waiting chat and worker in the panel, but leaves them out of its count', () => {
  const chat = (chatId: string, running: BotChatTreeChat['running']): BotChatTreeChat => ({
    chatId,
    title: chatId,
    origin: 'side',
    live: 'needs-you',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    running,
    runningTotal: running.length,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  })
  const worker = (dispatchId: string): BotChatTreeChat['running'][number] => ({
    key: dispatchId,
    title: dispatchId,
    state: 'needs-you',
    startedAt: 1,
    dispatchId
  })
  // The panel's asks (phoneNeedsYouAsks): each waiting chat, and each of its workers that asks.
  const mine = chat('mine', [worker('my-run'), worker('her-run')])
  const hers = chat('hers', [])
  const asks = [
    { key: 'chat:mine', open: { chat: mine } },
    { key: 'worker:my-run', open: { worker: mine.running[0]!, coordinator: 'mine' } },
    { key: 'worker:her-run', open: { worker: mine.running[1]!, coordinator: 'mine' } },
    { key: 'chat:hers', open: { chat: hers } }
  ]
  expect(asks).toHaveLength(4)
  const scope = botOthersWorkScope({
    chatIds: ['hers'],
    paneKeys: [],
    dispatchIds: ['her-run'],
    workspaces: [],
    automationIds: []
  })
  expect(asks.filter((ask) => !isOthersAsk(ask, scope)).map((ask) => ask.key)).toEqual([
    'chat:mine',
    'worker:my-run'
  ])
})
