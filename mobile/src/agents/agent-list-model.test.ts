import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { agentListRowsIn, buildAgentList, DEFAULT_AGENT_LIST_VIEW } from './agent-list-model'
import { selectActiveAgents, selectAgentsNeedingYou } from './agent-list-rows'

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

describe('buildAgentList Status grouping', () => {
  it('matches desktop Needs you and lists each agent once under its own status', () => {
    const agents = [
      entry('lead', 'waiting'),
      entry('worker-working', 'working', 'lead'),
      entry('worker-done', 'done', 'lead'),
      entry('worker-blocked', 'blocked', 'lead'),
      entry('worker-failed', 'failed', 'lead'),
      entry('asks', 'permission'),
      entry('failed', 'failed'),
      entry('unconfirmed', 'unconfirmed'),
      entry('interrupted', 'interrupted'),
      entry('working', 'monitoring')
    ]
    const input = {
      hosts: [{ id: 'host' }],
      hostStates: { host: 'connected' as const },
      worktreeInfo: { host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents } },
      now: NOW
    }

    const { sections } = buildAgentList(input, {
      view: DEFAULT_AGENT_LIST_VIEW,
      hostFilter: null,
      query: ''
    })
    expect(
      sections.map((section) => [
        section.kind,
        section.rows.map((row) => [row.key.slice('host:'.length), row.workers.length])
      ])
    ).toEqual([
      [
        'needs-you',
        [
          ['lead', 0],
          ['worker-blocked', 0],
          ['asks', 0]
        ]
      ],
      [
        'failed',
        [
          ['worker-failed', 0],
          ['failed', 0],
          ['unconfirmed', 0]
        ]
      ],
      [
        'working',
        [
          ['worker-working', 0],
          ['working', 0]
        ]
      ],
      [
        'done',
        [
          ['interrupted', 0],
          ['worker-done', 0]
        ]
      ]
    ])

    expect(selectAgentsNeedingYou(input).map((row) => row.key.slice('host:'.length))).toEqual([
      'lead',
      'worker-blocked',
      'asks'
    ])
    expect(selectActiveAgents(input).map((row) => row.key.slice('host:'.length))).toEqual([
      'lead',
      'worker-blocked',
      'asks',
      'worker-working',
      'working'
    ])
  })
})

describe('buildAgentList workspace grouping', () => {
  it("keeps a relayed server's workspace apart from the desktop's own with the same worktree id", () => {
    const own = entry('desk-pane', 'working')
    const relayed = {
      ...entry('server-pane', 'working'),
      executionHost: { id: 'runtime:build-mac' as const, label: 'Build Mac' }
    }
    const { sections } = buildAgentList(
      {
        hosts: [{ id: 'host' }],
        hostStates: { host: 'connected' as const },
        worktreeInfo: {
          host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents: [own, relayed] }
        },
        now: NOW
      },
      { view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'workspace' }, hostFilter: null, query: '' }
    )
    const workspaces = sections.filter((section) => section.kind === 'workspace')
    expect(workspaces.map((section) => section.rows.map((row) => row.entry.agent.paneKey))).toEqual(
      expect.arrayContaining([['desk-pane'], ['server-pane']])
    )
    expect(workspaces).toHaveLength(2)
  })
})

describe('buildAgentList row identity', () => {
  it.each([
    ['with its label', { id: 'runtime:build-mac' as const, label: 'Build Mac' }, undefined],
    // The native shell's catalog names the host by its bare id, and scopes its writes to it.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: HomeCatalog.ets stores that bare id in this field.
    ['by its bare id', 'runtime:build-mac' as unknown as HomeAgentEntry['executionHost'], false]
  ])(
    "keeps the desktop's waiting agent apart from a same-keyed pane of a relayed host named %s",
    (_named, executionHost, relayedUnread) => {
      const own = entry('pane', 'waiting')
      const relayed = { ...entry('pane', 'working'), executionHost }
      const input = {
        hosts: [{ id: 'host' }],
        hostStates: { host: 'connected' as const },
        worktreeInfo: {
          host: { hostId: 'host', totalWorktrees: 2, activeCount: 2, agents: [own, relayed] }
        },
        now: NOW
      }
      const { sections } = buildAgentList(input, {
        view: DEFAULT_AGENT_LIST_VIEW,
        hostFilter: null,
        query: ''
      })
      expect(agentListRowsIn(sections).map((row) => [row.key, row.dotState, row.unread])).toEqual([
        ['host:pane', 'waiting', false],
        ['host:runtime:build-mac:pane', 'working', relayedUnread]
      ])
      expect(selectAgentsNeedingYou(input).map((row) => row.key)).toEqual(['host:pane'])
    }
  )
})
