import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { homeAgentEntries, type HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { agentListRowsIn, buildAgentList, DEFAULT_AGENT_LIST_VIEW } from './agent-list-model'
import { selectActiveAgents, selectAgentsNeedingYou } from './agent-list-rows'

const NOW = 1_000_000

function entry(
  paneKey: string,
  status: AgentListStatus,
  childOf?: string,
  sortAt = NOW
): HomeAgentEntry {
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
      sortAt,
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
      // Finished after the interrupted agent, so it leads Done.
      entry('worker-done', 'done', 'lead', NOW + 1),
      entry('worker-blocked', 'blocked', 'lead'),
      entry('worker-failed', 'failed', 'lead'),
      entry('asks', 'permission'),
      entry('failed', 'failed'),
      entry('unconfirmed', 'unconfirmed'),
      entry('interrupted', 'interrupted'),
      entry('working', 'monitoring'),
      entry('resting', 'idle')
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
          ['failed', 0],
          ['worker-failed', 0],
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
          ['worker-done', 0],
          ['interrupted', 0]
        ]
      ],
      ['idle', [['resting', 0]]]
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

it('keeps bulk actions on the selected installation when its relay gives way to a direct connection', () => {
  const done = (paneKey: string, childOf?: string) => {
    const { agent } = entry(paneKey, 'done', childOf)
    if (agent.activity?.listed) {
      agent.activity.unread = true
      agent.activity.clearable = true
    }
    return agent
  }
  const workspace = { displayName: 'Demo', repo: 'repo', branch: 'main' }
  const local = [done('lead'), done('worker', 'lead')]
  const remote = [done('ssh-worker', 'lead')]
  const agents = homeAgentEntries([
    { ...workspace, worktreeId: 'desk', agents: local },
    { ...workspace, worktreeId: 'remote', hostId: 'ssh:build', agents: remote }
  ])
  const computer = (hostId: string) => ({ hostId, totalWorktrees: 2, activeCount: 2, agents })
  const input = {
    hosts: [{ id: 'mac' }, { id: 'clone' }],
    hostStates: { mac: 'connected', clone: 'connected' } as const,
    worktreeInfo: { mac: computer('mac'), clone: computer('clone') },
    agentHostDetails: (computerId: string, id: string) =>
      id === 'local' ? { installationId: 'shared', runtimeId: computerId } : undefined,
    now: NOW
  }
  const relay = {
    computerId: 'relay',
    id: 'runtime:mac',
    label: 'Mac',
    installationId: 'shared'
  } as const
  const view = {
    ...DEFAULT_AGENT_LIST_VIEW,
    groupBy: 'project',
    executionHost: { ...relay, runtimeId: 'mac' }
  } as const
  const options = { view, hostFilter: null, query: '' }
  const { sections } = buildAgentList(input, options)
  expect(agentListRowsIn(sections).map((row) => [row.key, row.unread, row.clearable])).toEqual([
    ['mac:lead', true, true],
    ['mac:worker', true, true]
  ])
  const ssh = { ...view.executionHost, id: 'ssh:build', via: relay.id } as const
  const filtered = buildAgentList(input, { ...options, view: { ...view, executionHost: ssh } })
  expect(agentListRowsIn(filtered.sections).map((row) => row.key)).toEqual(['mac:ssh-worker'])
  const cloneOnly = { ...input, worktreeInfo: { clone: input.worktreeInfo.clone } }
  expect(buildAgentList(cloneOnly, options).sections).toEqual([])
  const noRuntime = { ...view, executionHost: relay }
  expect(buildAgentList(cloneOnly, { ...options, view: noRuntime }).sections).toEqual([])
  const candidateWithoutRuntime = {
    ...cloneOnly,
    agentHostDetails: (_computerId: string, id: string) =>
      id === 'local' ? { installationId: 'shared' } : undefined
  }
  expect(buildAgentList(candidateWithoutRuntime, options).sections).toEqual([])
  expect(
    buildAgentList(input, { ...options, view: noRuntime, hostFilter: 'clone' }).sections
  ).toEqual([])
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

describe('buildAgentList Unread only', () => {
  // #68363: a relayed host's session waiting for permission dropped out of Needs you under
  // Unread only, because the row kept no unread of its own while the host's verdict was set.
  function relayed(paneKey: string, status: AgentListStatus, unread: boolean): HomeAgentEntry {
    const base = entry(paneKey, status)
    const activity = base.agent.activity?.listed ? { ...base.agent.activity, unread } : undefined
    return {
      ...base,
      agent: { ...base.agent, activity },
      executionHost: { id: 'runtime:build-mac' as const, label: 'Build Mac' }
    }
  }
  function unreadOnly(agents: HomeAgentEntry[], state: 'connected' | 'disconnected') {
    const { sections } = buildAgentList(
      {
        hosts: [{ id: 'host' }],
        hostStates: { host: state },
        worktreeInfo: {
          host: {
            hostId: 'host',
            totalWorktrees: 1,
            activeCount: 1,
            agents,
            ...(state === 'connected' ? {} : { lastSeenAgents: agents })
          }
        },
        now: NOW
      },
      { view: { ...DEFAULT_AGENT_LIST_VIEW, unreadOnly: true }, hostFilter: null, query: '' }
    )
    return sections.map((section) => [
      section.kind,
      section.rows.map((row) => [row.entry.agent.paneKey, row.unread, row.hostUnread])
    ])
  }

  it("keeps a relayed host's unread session on that host's verdict, offering no read actions", () => {
    expect(
      unreadOnly(
        [relayed('asks', 'permission', true), relayed('seen', 'permission', false)],
        'connected'
      )
    ).toEqual([['needs-you', [['asks', undefined, true]]]])
  })

  it('keeps a relayed coordinator for its unread worker', () => {
    const lead = relayed('lead', 'working', false)
    const worker = relayed('worker', 'permission', true)
    const workerActivity = worker.agent.activity?.listed
      ? { ...worker.agent.activity, childOf: 'lead' }
      : undefined
    const sections = buildAgentList(
      {
        hosts: [{ id: 'host' }],
        hostStates: { host: 'connected' as const },
        worktreeInfo: {
          host: {
            hostId: 'host',
            totalWorktrees: 1,
            activeCount: 1,
            agents: [
              lead,
              {
                ...worker,
                agent: { ...worker.agent, parentPaneKey: 'lead', activity: workerActivity }
              }
            ]
          }
        },
        now: NOW
      },
      {
        view: { ...DEFAULT_AGENT_LIST_VIEW, unreadOnly: true, groupBy: 'workspace' },
        hostFilter: null,
        query: ''
      }
    ).sections
    // The worker lists on its own too; the read coordinator stays only because of it.
    expect(
      sections.flatMap((section) => section.rows.map((row) => row.entry.agent.paneKey))
    ).toContain('lead')
  })

  it("claims nothing from a relayed host's last-seen verdict while the desktop is away", () => {
    // A stale row has no verdict the desktop backs now, so it is neither kept nor marked unread.
    expect(unreadOnly([relayed('asks', 'permission', true)], 'disconnected')).toEqual([])
  })
})
