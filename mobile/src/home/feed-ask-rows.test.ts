import { describe, expect, it } from 'vitest'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentListRow } from '../agents/agent-list-rows'
import { feedAskNames, feedAskTitle, type FeedAskRow } from './feed-ask-rows'

function makeAgentAskRow(title: string, workspaceName: string, repo = 'orca'): FeedAskRow {
  const agent: RuntimeWorktreeAgentRow = {
    paneKey: 'pane-1',
    parentPaneKey: null,
    state: 'waiting',
    agentType: 'claude',
    prompt: 'Approve test run',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1_000,
    updatedAt: 1_000
  }
  const row: AgentListRow = {
    key: 'host:pane-1',
    hostId: 'host',
    entry: { worktreeId: 'wt-1', workspaceName, repo, branch: workspaceName, agent },
    title,
    forked: false,
    dotState: 'waiting',
    timeAt: 1_000,
    placedAt: 1_000,
    place: 'open',
    stale: false,
    offline: false,
    clearable: false,
    depth: 0,
    workers: []
  }
  return {
    kind: 'agent',
    key: 'agent:host:pane-1',
    at: 1_000,
    ask: { kind: 'agent', key: 'agent:host:pane-1', at: 1_000, row, ask: 'Approve command?' }
  }
}

describe('feedAskTitle and feedAskNames', () => {
  it('leads agent ask rows with the chat title and deduplicates project/workspace context', () => {
    const titled = makeAgentAskRow('Fix auth redirect', 'main', 'webapp')
    expect(feedAskTitle(titled)).toBe('Fix auth redirect')
    expect(feedAskNames(titled)).toEqual({
      title: 'Fix auth redirect',
      detail: 'webapp · main'
    })

    const folder = makeAgentAskRow('Fix auth redirect', 'webapp', 'webapp')
    expect(feedAskNames(folder)).toEqual({
      title: 'Fix auth redirect',
      detail: 'webapp'
    })

    const untitled = makeAgentAskRow('   ', 'main', 'webapp')
    expect(feedAskTitle(untitled)).toBe('main')
    expect(feedAskNames(untitled)).toEqual({
      title: 'main',
      detail: 'webapp'
    })

    const markdown = makeAgentAskRow('**Fix** `auth`', 'Fix auth', 'webapp')
    expect(feedAskTitle(markdown)).toBe('Fix auth')
    expect(feedAskNames(markdown)).toEqual({
      title: 'Fix auth',
      detail: 'webapp'
    })
  })
})
