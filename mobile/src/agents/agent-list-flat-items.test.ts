import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { buildAgentList, DEFAULT_AGENT_LIST_VIEW } from './agent-list-model'
import {
  agentIdleDisclosureKey,
  agentWorkersDisclosureKey,
  flattenAgentListItems
} from './agent-list-flat-items'

const NOW = 1_000_000

function entry(paneKey: string, status: AgentListStatus, childOf?: string): HomeAgentEntry {
  const agent: RuntimeWorktreeAgentRow = {
    paneKey,
    parentPaneKey: childOf ?? null,
    state: 'done',
    agentType: 'claude',
    prompt: paneKey,
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: NOW,
    updatedAt: NOW,
    activity: {
      listed: true,
      status,
      unread: false,
      clearable: false,
      sortAt: NOW,
      title: paneKey,
      ...(childOf ? { childOf } : {})
    }
  }
  return { worktreeId: 'wt', workspaceName: 'wt', repo: 'repo', branch: 'b', agent }
}

describe('flattenAgentListItems', () => {
  it('assigns unique keys and card bounds across surfaced workers and idle folds', () => {
    const input = {
      hosts: [{ id: 'host' }],
      hostStates: { host: 'connected' as const },
      worktreeInfo: {
        host: {
          hostId: 'host',
          totalWorktrees: 1,
          activeCount: 1,
          agents: [entry('lead', 'working'), entry('w', 'waiting', 'lead'), entry('idle', 'idle')]
        }
      },
      now: NOW
    }
    const desktop = buildAgentList(input, {
      view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'desktop' },
      hostFilter: null,
      query: ''
    }).sections
    const openLead = agentWorkersDisclosureKey({ key: 'host:lead' })
    const desktopItems = flattenAgentListItems(desktop, 'desktop', (k) => k === openLead)
    expect(new Set(desktopItems.map((i) => i.key)).size).toBe(desktopItems.length)
    expect(
      desktopItems.map((i) =>
        i.kind === 'heading'
          ? ['heading', i.first]
          : [i.kind, i.key, i.firstInGroup, i.lastInGroup, i.showSeparator]
      )
    ).toEqual([
      ['heading', true],
      ['row', 'host:host:w', true, false, false],
      ['row', 'host:host:lead', false, false, true],
      ['row', 'host:host:lead>host:w', false, false, true],
      ['row', 'host:host:idle', false, true, true]
    ])

    const status = buildAgentList(input, {
      view: DEFAULT_AGENT_LIST_VIEW,
      hostFilter: null,
      query: ''
    }).sections
    const collapsed = flattenAgentListItems(status, 'status', () => false)
    expect(collapsed.at(-1)).toMatchObject({
      kind: 'idle-fold',
      firstInGroup: true,
      lastInGroup: true,
      showSeparator: false,
      open: false
    })
    const idleKey = agentIdleDisclosureKey('status')
    const expanded = flattenAgentListItems(status, 'status', (k) => k === idleKey)
    expect(expanded.slice(-2)).toMatchObject([
      { kind: 'idle-fold', firstInGroup: true, lastInGroup: false, open: true },
      { kind: 'row', firstInGroup: false, lastInGroup: true, showSeparator: true }
    ])
  })
})
