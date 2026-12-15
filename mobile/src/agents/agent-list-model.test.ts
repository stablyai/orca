import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { buildAgentList, DEFAULT_AGENT_LIST_VIEW } from './agent-list-model'
import { selectActiveAgents, selectAgentsNeedingYou } from './agent-list-rows'
import { computerProjectCatalog } from '../worktree/project-sections/computer-project-place'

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

describe('buildAgentList Project grouping', () => {
  it('lists one remote project once across computers, naming each row its computer', () => {
    const on = (repoId: string, paneKey: string): HomeAgentEntry => ({
      ...entry(paneKey, 'working'),
      worktreeId: `${repoId}::/w`,
      repoId
    })
    const info = (hostId: string, agents: HomeAgentEntry[]) => ({
      hostId,
      totalWorktrees: 1,
      activeCount: 1,
      agents
    })
    const catalogOf = (repoId: string, projectId: string) =>
      computerProjectCatalog({
        repos: [{ id: repoId, displayName: 'web', path: '/w' }],
        projects: [{ id: projectId, displayName: 'Web' }],
        setups: [
          {
            id: `s-${repoId}`,
            projectId,
            hostId: 'local',
            repoId,
            path: '/w',
            displayName: 'web',
            setupMethod: 'legacy-repo'
          }
        ],
        projectOrderBy: 'manual'
      })
    const input = {
      hosts: [{ id: 'mac' }, { id: 'pc' }],
      hostStates: { mac: 'connected' as const, pc: 'connected' as const },
      worktreeInfo: { mac: info('mac', [on('r1', 'a')]), pc: info('pc', [on('r9', 'b')]) },
      now: NOW
    }
    const { sections } = buildAgentList(input, {
      view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'project' },
      hostFilter: null,
      query: '',
      projectCatalogs: {
        mac: catalogOf('r1', 'github:acme/web'),
        pc: catalogOf('r9', 'github:acme/web')
      }
    })
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ title: 'Web', nameDesktop: true })
    expect(sections[0]?.hostId).toBeUndefined()
    expect(sections[0]?.rows).toHaveLength(2)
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
