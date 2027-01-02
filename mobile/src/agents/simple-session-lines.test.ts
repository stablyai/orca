import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import type { AgentListRow } from './agent-list-rows'
import { simpleSessionLines } from './simple-session-lines'

function makeRow(overrides: {
  title?: string
  workspaceName?: string
  repo?: string
  depth?: number
  executionHostLabel?: string
  bot?: HomeAgentEntry['bot']
  agent?: Partial<RuntimeWorktreeAgentRow>
}): AgentListRow {
  const agent: RuntimeWorktreeAgentRow = {
    paneKey: 'pane-1',
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    prompt: 'Investigate mobile chat titles',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 1_000,
    ...overrides.agent
  }
  const entry: HomeAgentEntry = {
    worktreeId: 'wt-1',
    workspaceName: overrides.workspaceName ?? 'master',
    repo: overrides.repo ?? 'orca',
    branch: 'master',
    agent,
    ...(overrides.executionHostLabel
      ? { executionHost: { id: 'ssh:devbox' as const, label: overrides.executionHostLabel } }
      : {}),
    ...(overrides.bot ? { bot: overrides.bot } : {})
  }
  return {
    key: 'host:pane-1',
    hostId: 'host',
    entry,
    title: overrides.title ?? 'Fix mobile chat titles',
    forked: false,
    dotState: 'working',
    timeAt: 1_000,
    placedAt: 1_000,
    place: 'open',
    stale: false,
    offline: false,
    clearable: false,
    depth: overrides.depth ?? 0,
    workers: []
  }
}

describe('simpleSessionLines', () => {
  it('leads top-level workspace rows with the chat title and deduplicates project/workspace context', () => {
    expect(
      simpleSessionLines(
        makeRow({ title: 'Fix mobile chat titles', repo: 'orca', workspaceName: 'master' }),
        'workspace',
        null
      )
    ).toEqual({
      title: 'Fix mobile chat titles',
      chatTitle: true,
      detail: 'orca · master',
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: 'Fix mobile chat titles', repo: 'orca', workspaceName: 'Orca' }),
        'workspace',
        null
      )
    ).toEqual({
      title: 'Fix mobile chat titles',
      chatTitle: true,
      detail: 'orca',
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: 'master', repo: 'orca', workspaceName: 'Master' }),
        'workspace',
        null
      )
    ).toEqual({
      title: 'master',
      chatTitle: true,
      detail: 'orca',
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: 'master', repo: '', workspaceName: 'master' }),
        'workspace',
        null
      )
    ).toEqual({
      title: 'master',
      chatTitle: true,
      detail: null,
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: '   ', repo: 'webapp', workspaceName: 'main' }),
        'workspace',
        null,
        true
      )
    ).toEqual({
      title: 'main',
      chatTitle: false,
      detail: 'webapp',
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: '**Fix** `auth`', repo: 'orca', workspaceName: 'Fix auth' }),
        'workspace',
        null
      )
    ).toEqual({
      title: 'Fix auth',
      chatTitle: true,
      detail: 'orca',
      place: null
    })
  })

  it('keeps distinct chat titles across different repos sharing main', () => {
    expect(
      simpleSessionLines(
        makeRow({ title: 'Fix auth redirect', repo: 'webapp', workspaceName: 'main' }),
        'workspace',
        null,
        true
      )
    ).toEqual({
      title: 'Fix auth redirect',
      chatTitle: true,
      detail: 'webapp · main',
      place: null
    })

    expect(
      simpleSessionLines(
        makeRow({ title: 'Rotate signing keys', repo: 'infra', workspaceName: 'main' }),
        'workspace',
        null,
        true
      )
    ).toEqual({
      title: 'Rotate signing keys',
      chatTitle: true,
      detail: 'infra · main',
      place: null
    })
  })

  it('keeps relay host and computer place alongside project/workspace context on Feed and Sessions', () => {
    const row = makeRow({
      title: 'Fix mobile chat titles',
      repo: 'orca',
      workspaceName: 'master',
      executionHostLabel: 'WSL'
    })
    expect(simpleSessionLines(row, 'workspace', 'Mac Studio', true)).toEqual({
      title: 'Fix mobile chat titles',
      chatTitle: true,
      detail: 'orca · master',
      place: 'WSL · Mac Studio'
    })
    expect(simpleSessionLines(row, 'workspace', 'Mac Studio')).toEqual({
      title: 'Fix mobile chat titles',
      chatTitle: true,
      detail: 'orca · master',
      place: 'WSL · Mac Studio'
    })
  })

  it('distinguishes a bot Home chat from a side chat named Home and preserves workers', () => {
    const botHome = makeRow({
      title: 'Home',
      bot: { id: 'bot-1', name: 'Release Bot', avatar: null, chatSessionId: 'chat-1' },
      agent: {
        paneKey: chatPaneKey('chat-1'),
        botLatestRequest: { from: 'person', name: 'Ana', text: '**Ship** build' }
      }
    })
    expect(simpleSessionLines(botHome, 'workspace', 'Mac Studio')).toEqual({
      title: 'Release Bot',
      chatTitle: false,
      detail: 'Ana · Ship build',
      place: null
    })
    expect(simpleSessionLines(botHome, 'workspace', 'Mac Studio', true)).toEqual({
      title: 'Release Bot',
      chatTitle: false,
      detail: 'Ana · Ship build',
      place: 'Mac Studio'
    })

    const botSideChatNamedHome = makeRow({
      title: 'Home',
      bot: { id: 'bot-1', name: 'Release Bot', avatar: null, chatSessionId: 'chat-1' },
      agent: {
        paneKey: chatPaneKey('chat-2'),
        botLatestRequest: { from: 'person', name: 'Ana', text: 'Check logs' }
      }
    })
    expect(simpleSessionLines(botSideChatNamedHome, 'workspace', 'Mac Studio', true)).toEqual({
      title: 'Home',
      chatTitle: true,
      detail: 'Ana · Check logs',
      place: 'Mac Studio'
    })

    const workerRow = makeRow({ title: 'Codebase Researcher', depth: 1 })
    expect(simpleSessionLines(workerRow, 'workspace', 'Mac Studio')).toEqual({
      title: 'Codebase Researcher',
      chatTitle: true,
      detail: null,
      place: 'Mac Studio'
    })

    const groupedRow = makeRow({ title: 'Fix mobile chat titles', depth: 0 })
    expect(simpleSessionLines(groupedRow, 'agent', null)).toEqual({
      title: 'Fix mobile chat titles',
      chatTitle: true,
      detail: null,
      place: null
    })
  })
})
