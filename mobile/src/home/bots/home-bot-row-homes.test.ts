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

  it('counts a working top-level stamped workspace in the Home row line just like a nested worker', () => {
    const read: HomeComputerBots = {
      answers: [
        {
          ...answer(LOCAL_EXECUTION_HOST_ID, desktopBot),
          installationId: 'inst-desk'
        }
      ],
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
      worktreeInfo: {
        'mac-1': {
          hostId: 'mac-1',
          totalWorktrees: 2,
          activeCount: 1,
          agents: [],
          rows: [
            {
              worktreeId: home,
              repoId: 'bots',
              repo: 'bots',
              branch: '',
              displayName: desktopBot.name,
              path: '/bots/desk-bot',
              workspaceKind: 'folder-workspace',
              liveTerminalCount: 0,
              hasAttachedPty: false,
              unread: false,
              isPinned: false,
              linkedPR: null
            },
            {
              worktreeId: 'repo::/work/top-worker',
              repoId: 'repo',
              repo: 'repo',
              branch: 'feat/top',
              displayName: 'top-worker',
              path: '/work/top-worker',
              status: 'working',
              botOwner: {
                installationId: 'inst-desk',
                botId: desktopBot.id,
                how: 'created',
                placement: 'top-level'
              },
              liveTerminalCount: 1,
              hasAttachedPty: true,
              unread: false,
              isPinned: false,
              linkedPR: null
            }
          ]
        }
      },
      now: NOW,
      t
    })
    const row = rows.find((entry) => entry.kind === 'bot' && entry.bot.id === desktopBot.id)
    expect(row?.kind === 'bot' ? row.line : null).toEqual({ kind: 'workingElsewhere', count: 1 })
  })

  it("offers each bot's settings by its own computer's answer, and none on a kept row", () => {
    const takesItems = (entry: ReturnType<typeof answer>) => ({
      ...entry,
      answer: { ...entry.answer, takesItems: true as const }
    })
    const local = answer(LOCAL_EXECUTION_HOST_ID, desktopBot)
    const read: HomeComputerBots = {
      // The paired computer serves settings to phones; its older server doesn't.
      answers: [takesItems(local), answer(SERVER, serverBot)],
      groupsByKey: {},
      accessRequests: {},
      epoch: 'epoch-1',
      readAt: 1000
    }
    const input = {
      hosts: [{ id: 'mac-1', name: 'My Mac' }],
      hostStates: { 'mac-1': 'connected' as const },
      unreachableHosts: new Set<string>(),
      botsByHost: { 'mac-1': read },
      freshHosts: new Set(['mac-1']),
      kept: {},
      hydrated: new Set(['mac-1']),
      worktreeInfo: {},
      now: NOW,
      t
    }
    const settingsOf = (rows: ReturnType<typeof homeBotRows>['rows']) =>
      Object.fromEntries(
        rows.flatMap((row) => (row.kind === 'bot' ? [[row.bot.id, row.takesSettings]] : []))
      )
    expect(settingsOf(homeBotRows(input).rows)).toEqual({
      'desk-bot': true,
      'server-bot': undefined
    })
    // Before this connection's read, the kept answer draws the row without it.
    const kept = homeBotRows({
      ...input,
      freshHosts: new Set<string>(),
      kept: {
        'mac-1': {
          answers: [{ ...takesItems(local), readAt: 900 }],
          groupsByKey: {},
          lastActivity: {}
        }
      }
    })
    expect(settingsOf(kept.rows)).toEqual({ 'desk-bot': undefined })
  })

  it('deduplicates direct offline and relayed unreachable hosts by installationId while keeping same-name computers apart', () => {
    const relayedKey = hostBotsKey('mac-1', SERVER)
    const unreachable = {
      key: relayedKey,
      pairedHostId: 'mac-1',
      executionHost: SERVER,
      serverLabel: 'Relayed Studio',
      installationId: 'inst-b',
      answer: { kind: 'unreachable' as const }
    }
    const run = (
      other: { id: string; name: string; installationId?: string },
      relayed: HomeComputerBots['answers'][number] = unreachable
    ) =>
      homeBotRows({
        hosts: [{ id: 'mac-1', name: 'My Mac', installationId: 'inst-a' }, other],
        hostStates: { 'mac-1': 'connected', [other.id]: 'disconnected' },
        unreachableHosts: new Set([other.id]),
        botsByHost: {
          'mac-1': {
            answers: [
              { ...answer(LOCAL_EXECUTION_HOST_ID, desktopBot), installationId: 'inst-a' },
              relayed
            ],
            groupsByKey: { [hostBotsKey('mac-1', LOCAL_EXECUTION_HOST_ID)]: [] },
            accessRequests: {},
            epoch: 'epoch-1',
            readAt: 1000
          }
        },
        freshHosts: new Set(['mac-1']),
        kept: {},
        hydrated: new Set(['mac-1', other.id]),
        worktreeInfo: {},
        now: NOW,
        t
      })

    expect(run({ id: 'host-b', name: 'My Studio', installationId: 'inst-b' }).unavailable).toEqual([
      { key: 'host-b', label: 'My Studio', reason: 'unreachable' }
    ])
    const liveViaRelay = run(
      { id: 'host-b', name: 'My Studio', installationId: 'inst-b' },
      { ...unreachable, answer: answer(SERVER, serverBot).answer }
    )
    expect(liveViaRelay.unavailable).toEqual([])
    expect(liveViaRelay.rows.map((entry) => entry.title)).toEqual(['desk-bot', 'server-bot'])
    expect(
      run({ id: 'host-c', name: 'Relayed Studio', installationId: 'inst-c' }).unavailable
    ).toEqual([
      { key: relayedKey, label: 'Relayed Studio', reason: 'unreachable', desktopLabel: 'My Mac' },
      { key: 'host-c', label: 'Relayed Studio', reason: 'unreachable' }
    ])
  })
})
