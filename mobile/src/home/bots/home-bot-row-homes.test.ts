// A bot's dot reads only its own home's agents, by the host the home runs on: a relayed host's workspace
// can share a worktree id with one of the paired computer's own.
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { botHomeWorktreeId, hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema, type PhoneBot } from '../../bots/host-bots-operations'
import type { Translate } from '../../i18n/mobile-i18n'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'
import { homeBotRows } from './home-bot-rows'
import { botRow } from './home-bot-row-views'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { HomeComputerBots } from './home-bots-query'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate
const SERVER: `runtime:${string}` = 'runtime:build-mac'
const NOW = 2000

function makeBot(id: string, folderWorkspaceId: string): PhoneBot {
  return phoneBotSchema.parse({
    id,
    name: id,
    folder: id,
    folderWorkspaceId,
    agent: 'claude',
    paused: false,
    avatar: null,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false
  })
}

function working(worktreeId: string, paneKey: string, server?: boolean): HomeAgentEntry {
  const agent: RuntimeWorktreeAgentRow = {
    paneKey,
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: paneKey,
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: NOW,
    updatedAt: NOW
  }
  return {
    worktreeId,
    workspaceName: worktreeId,
    repo: 'repo',
    branch: 'b',
    agent,
    ...(server ? { executionHost: { id: SERVER, label: 'Build Mac' } } : {})
  }
}

function answer(executionHost: ExecutionHostId, bot: PhoneBot) {
  return {
    key: hostBotsKey('mac-1', executionHost),
    pairedHostId: 'mac-1',
    executionHost,
    ...(executionHost === LOCAL_EXECUTION_HOST_ID ? {} : { serverLabel: 'Build Mac' }),
    answer: {
      kind: 'bots' as const,
      bots: [bot],
      hideBotCreated: false,
      view: DEFAULT_BOT_SIDEBAR_VIEW,
      enabled: true,
      takesCreate: true,
      takesTemplates: true,
      waits: {},
      needsYou: {}
    }
  }
}

function dots(agents: HomeAgentEntry[], bots: PhoneBot[]): Record<string, unknown> {
  const read: HomeComputerBots = {
    answers: [answer(LOCAL_EXECUTION_HOST_ID, bots[0]!), answer(SERVER, bots[1]!)],
    groupsByKey: {},
    accessRequests: {},
    epoch: 'epoch-1',
    readAt: 1000
  }
  const { rows } = homeBotRows({
    hosts: [{ id: 'mac-1', name: 'My Mac' }],
    hostStates: { 'mac-1': 'connected' },
    unreachableHosts: new Set(),
    botsByHost: { 'mac-1': read },
    freshHosts: new Set(['mac-1']),
    kept: {},
    hydrated: new Set(['mac-1']),
    worktreeInfo: { 'mac-1': { hostId: 'mac-1', totalWorktrees: 1, activeCount: 0, agents } },
    now: NOW,
    t
  })
  return Object.fromEntries(
    rows.flatMap((row) => (row.kind === 'bot' ? [[row.bot.id, row.dot]] : []))
  )
}

describe('Home bot dots by host-qualified home', () => {
  const desktopBot = makeBot('desk-bot', 'fw-shared')
  // The same folder workspace id on the paired server: its home has the same worktree id.
  const serverBot = makeBot('server-bot', 'fw-shared')
  const home = botHomeWorktreeId(desktopBot)

  it("keeps a relayed server's agents out of the desktop bot whose home shares their worktree id", () => {
    const quiet = dots([], [desktopBot, serverBot])
    const serverBusy = dots([working(home, 'pane-1', true)], [desktopBot, serverBot])
    expect(serverBusy['desk-bot']).toEqual(quiet['desk-bot'])
  })

  it("still finds a relayed host's bot home agents (a WSL host's or a server's)", () => {
    expect(dots([working(home, 'pane-1', true)], [desktopBot, serverBot])['server-bot']).toBe(
      'working'
    )
  })

  it("keeps the desktop's own agents out of the relayed host's bot", () => {
    const desktopBusy = dots([working(home, 'pane-1')], [desktopBot, serverBot])
    expect(desktopBusy['desk-bot']).toBe('working')
    expect(desktopBusy['server-bot']).toEqual(dots([], [desktopBot, serverBot])['server-bot'])
  })
})

it('keeps the exact pane address of the side chat named by a bot preview', () => {
  const bot = makeBot('bot', 'fw-bot')
  const home = botHomeWorktreeId(bot)
  const older = chatPaneKey('older-side-chat')
  const newer = chatPaneKey('newer-side-chat')
  const prior = working(home, older)
  prior.agent.updatedAt = NOW - 1
  const row = botRow(
    {
      placeKey: 'mac-1',
      computerKey: 'mac-1',
      pairedHostId: 'mac-1',
      executionHost: LOCAL_EXECUTION_HOST_ID,
      hostLabel: 'My Mac'
    },
    answer(LOCAL_EXECUTION_HOST_ID, bot).answer,
    bot,
    [prior, working(home, newer)],
    NOW,
    {
      access: [],
      own: {
        chats: [
          { paneKey: older, title: 'Build checks' },
          { paneKey: newer, title: 'Build checks' }
        ]
      }
    },
    t
  )
  expect(row).toMatchObject({
    kind: 'bot',
    line: { place: { label: 'Build checks', sideChatPaneKey: newer } }
  })
})
