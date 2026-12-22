import { describe, expect, it } from 'vitest'
import type { BotItem } from '../../../src/shared/bots/bot-items'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { AgentListRow } from '../agents/agent-list-rows'
import type { PhoneBot } from '../bots/host-bots-operations'
import type { HomeBotRow } from './bots/home-bot-row-views'
import { botAskCount, feedAskRows, type FeedAskRow } from './feed-ask-rows'
import type { FeedAsk } from './use-feed-asks'

const NOW = Date.UTC(2026, 3, 1, 12, 0, 0)

function makeBotRow(id: string): Extract<HomeBotRow, { kind: 'bot' }> {
  const bot: PhoneBot = {
    id,
    name: `Bot ${id}`,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    paused: false,
    agent: 'claude',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
  return {
    kind: 'bot',
    key: `host-1\nbot:${id}`,
    placeKey: 'host-1',
    computerKey: 'host-1',
    pairedHostId: 'host-1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Mac',
    title: `Bot ${id}`,
    bot,
    dot: 'active',
    line: null,
    asking: true,
    preview: '',
    age: '1m',
    unread: false,
    needsYou: 1,
    activityAt: NOW
  }
}

function makeAccessAsk(
  bot: Extract<HomeBotRow, { kind: 'bot' }>,
  requestId: string,
  at: number
): Extract<FeedAsk, { kind: 'access' }> {
  const request: ConnectorAccessRequest = {
    requestId,
    botId: bot.bot.id,
    source: 'slack',
    workspaceId: 'ws-1',
    workspaceName: 'Acme',
    requester: { id: 'u-1', name: 'Alice', handle: 'alice', detail: 'Alice' },
    createdAt: at,
    expiresAt: NOW + 60_000
  }
  return { kind: 'access', key: `${bot.key}\naccess:${requestId}`, at, bot, request }
}

function makeItemAsk(
  bot: Extract<HomeBotRow, { kind: 'bot' }>,
  uid: string,
  at: number
): Extract<FeedAsk, { kind: 'item' }> {
  const item: BotItem = {
    uid,
    number: 1,
    owner: { botId: bot.bot.id, name: bot.title },
    title: 'Item',
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: `chat-${bot.bot.id}`, kind: 'home', title: null },
    madeBy: null,
    question: { eventId: 'e1', text: 'Need input?' },
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: at,
    createdAt: at,
    updatedAt: at,
    closedAt: null
  }
  return { kind: 'item', key: `${bot.key}\nitem:${uid}`, at, bot, item, question: 'Need input?' }
}

function makeBotChatAsk(botId: string, at: number): Extract<FeedAsk, { kind: 'agent' }> {
  const row: AgentListRow = {
    key: `host-1:chat-${botId}`,
    hostId: 'host-1',
    entry: {
      worktreeId: `wt-${botId}`,
      workspaceName: `Bot ${botId}`,
      repo: 'bots',
      branch: 'main',
      agent: {
        paneKey: `chat-${botId}`,
        parentPaneKey: null,
        agentType: 'claude',
        state: 'blocked',
        prompt: 'Run tests',
        taskTitle: null,
        displayName: null,
        toolName: 'Bash',
        toolInput: 'pnpm test',
        lastAssistantMessage: null,
        interrupted: false,
        stateStartedAt: at,
        updatedAt: at
      },
      bot: { id: botId, name: `Bot ${botId}`, avatar: null }
    },
    title: `Bot ${botId}`,
    forked: false,
    dotState: 'permission',
    timeAt: at,
    stale: false,
    offline: false,
    clearable: false,
    depth: 0,
    workers: []
  }
  return { kind: 'agent', key: row.key, at, row, ask: 'Wants to run pnpm' }
}

describe('feedAskRows', () => {
  it('adds unfetched waiting item counts once per bot line and conserves the total ask count', () => {
    const fetched = makeBotRow('fetched')
    const accessAndItems = makeBotRow('past-cap-access')
    const chatAndItems = makeBotRow('past-cap-chat')
    const lineless = makeBotRow('past-cap-only-items')
    const bots: HomeBotRow[] = [fetched, accessAndItems, chatAndItems, lineless]

    const asks: FeedAsk[] = [
      makeAccessAsk(fetched, 'req-fetched', NOW - 100),
      makeItemAsk(fetched, 'item-fetched', NOW - 200),
      makeAccessAsk(accessAndItems, 'req-a1', NOW - 300),
      makeAccessAsk(accessAndItems, 'req-a2', NOW - 400),
      makeBotChatAsk(chatAndItems.bot.id, NOW - 500)
    ]

    const unfetchedItemsByBot = new Map<string, number>([
      [accessAndItems.key, 2],
      [chatAndItems.key, 1],
      [lineless.key, 3]
    ])
    const unfetchedAsks = 6

    const rows = feedAskRows(asks, bots, unfetchedItemsByBot)
    const byBotId = new Map<string, Extract<FeedAskRow, { kind: 'bot' }>>()
    for (const row of rows) {
      if (row.kind === 'bot') {
        byBotId.set(row.bot.bot.id, row)
      }
    }

    // Fetched bot (not in unfetchedItemsByBot): 1 access + 1 item -> more === 1, no double count.
    expect(byBotId.get('fetched')?.more).toBe(1)
    // Past-cap bot with 2 access requests + 2 unfetched items -> more === 3 (unfetched added once).
    expect(byBotId.get('past-cap-access')?.more).toBe(3)
    // Past-cap bot with waiting chat + 1 unfetched item -> more === 1 (keeps more > 0 invariant).
    expect(byBotId.get('past-cap-chat')?.more).toBe(1)
    // Bot with only unfetched items stays off lines (never a bare count).
    expect(byBotId.has('past-cap-only-items')).toBe(false)

    // Conservation invariant: line totals (8) + lineless unfetched (3) === total asks (11).
    expect(botAskCount(rows) + 3).toBe(11)
    // Bots tab badge formula (without unfetchedItemsByBot) counts 5 listed + 6 unfetched = 11.
    expect(botAskCount(feedAskRows(asks, bots))).toBe(5)
    expect(botAskCount(feedAskRows(asks, bots)) + unfetchedAsks).toBe(11)
  })
})
