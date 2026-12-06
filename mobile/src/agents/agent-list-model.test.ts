import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { HomeAgentEntry } from '../worktree/catalog/home-worktree-info'
import { buildAgentList, DEFAULT_AGENT_LIST_VIEW, type AgentListView } from './agent-list-model'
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

describe('buildAgentList Working and Unread filters', () => {
  // Helper to create an entry with specific unread status
  function entryWithUnread(
    paneKey: string,
    status: AgentListStatus,
    unread: boolean,
    childOf?: string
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
        unread,
        clearable: false,
        sortAt: NOW,
        title: paneKey,
        ...(childOf ? { childOf } : {})
      }
    }
    return { worktreeId: 'wt', workspaceName: 'wt', repo: 'repo', branch: 'b', agent }
  }

  const agents = [
    entryWithUnread('working-unread', 'working', true),
    entryWithUnread('working-read', 'working', false),
    entryWithUnread('done-unread', 'done', true),
    entryWithUnread('done-read', 'done', false),
    entryWithUnread('needs-you', 'waiting', false)
  ]

  const input = {
    hosts: [{ id: 'host' }],
    hostStates: { host: 'connected' as const },
    worktreeInfo: { host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents } },
    now: NOW
  }

  it('shows all sessions when neither filter is selected', () => {
    const view: AgentListView = {
      ...DEFAULT_AGENT_LIST_VIEW,
      workingOnly: false,
      unreadOnly: false
    }
    const { sections } = buildAgentList(input, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))
    expect(allRows).toContain('working-unread')
    expect(allRows).toContain('working-read')
    expect(allRows).toContain('done-unread')
    expect(allRows).toContain('done-read')
    expect(allRows).toContain('needs-you')
  })

  it('shows only working sessions when Working filter is on', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: true, unreadOnly: false }
    const { sections } = buildAgentList(input, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))
    expect(allRows).toContain('working-unread')
    expect(allRows).toContain('working-read')
    // needs-you is NOT in the working group per requirements
    expect(allRows).not.toContain('needs-you')
    expect(allRows).not.toContain('done-unread')
    expect(allRows).not.toContain('done-read')
  })

  it('shows only unread sessions when Unread filter is on', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: false, unreadOnly: true }
    const { sections } = buildAgentList(input, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))
    expect(allRows).toContain('working-unread')
    expect(allRows).toContain('done-unread')
    expect(allRows).not.toContain('working-read')
    expect(allRows).not.toContain('done-read')
    expect(allRows).not.toContain('needs-you')
  })

  it('shows sessions matching either filter when both are on (OR logic)', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: true, unreadOnly: true }
    const { sections } = buildAgentList(input, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))
    // Working filter matches: working-unread, working-read
    // Unread filter matches: working-unread, done-unread
    // OR: all of them, but working-unread appears once
    expect(allRows).toContain('working-unread')
    expect(allRows).toContain('working-read')
    expect(allRows).toContain('done-unread')
    // needs-you is not in working group and not unread, so it should not appear
    expect(allRows).not.toContain('needs-you')
    expect(allRows).not.toContain('done-read')
    // Each session appears exactly once
    const uniqueRows = new Set(allRows)
    expect(uniqueRows.size).toBe(allRows.length)
  })

  it('keeps recently-read session visible in Unread filter for 5 minutes', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: false, unreadOnly: true }

    // Create a session that was unread, then opened (now unread=false)
    const agentsAfterRead = [
      entryWithUnread('working-unread', 'working', true),
      entryWithUnread('working-read', 'working', false),
      entryWithUnread('done-unread', 'done', false), // Was unread, now read
      entryWithUnread('done-read', 'done', false),
      entryWithUnread('needs-you', 'waiting', false)
    ]

    const inputAfterRead = {
      ...input,
      worktreeInfo: {
        host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents: agentsAfterRead }
      }
    }

    // Simulate the session was opened 1 minute ago (within grace period)
    const readAt = NOW - 60 * 1000 // 1 minute ago
    const inputWithGrace = {
      ...inputAfterRead,
      readGrace: { 'host:done-unread': readAt }
    }

    const { sections } = buildAgentList(inputWithGrace, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))

    // The session should still be visible due to grace period
    expect(allRows).toContain('done-unread')
    expect(allRows).toContain('working-unread')
  })

  it('removes session from Unread filter after 5 minutes', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: false, unreadOnly: true }

    // Create a session that was unread, then opened (now unread=false)
    const agentsAfterRead = [
      entryWithUnread('working-unread', 'working', true),
      entryWithUnread('working-read', 'working', false),
      entryWithUnread('done-unread', 'done', false), // Was unread, now read
      entryWithUnread('done-read', 'done', false),
      entryWithUnread('needs-you', 'waiting', false)
    ]

    const inputAfterRead = {
      ...input,
      worktreeInfo: {
        host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents: agentsAfterRead }
      }
    }

    // Simulate the session was opened 6 minutes ago (outside grace period)
    const readAt = NOW - 6 * 60 * 1000 // 6 minutes ago
    const inputWithGrace = {
      ...inputAfterRead,
      readGrace: { 'host:done-unread': readAt }
    }

    const { sections } = buildAgentList(inputWithGrace, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))

    // The session should NOT be visible (grace period expired and it's now read)
    expect(allRows).not.toContain('done-unread')
    // working-unread is still unread, so it should be visible
    expect(allRows).toContain('working-unread')
  })

  it('working session stays visible when both filters active', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: true, unreadOnly: true }

    // A working session that is also unread should appear once
    const { sections } = buildAgentList(input, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))

    expect(allRows).toContain('working-unread')
    // Count occurrences - should be exactly 1
    const workingUnreadCount = allRows.filter((r) => r === 'working-unread').length
    expect(workingUnreadCount).toBe(1)
  })

  it('grace period boundary: visible at 299999ms, hidden at 300000ms', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: false, unreadOnly: true }

    // Create a session that was unread, then opened (now unread=false)
    const agentsAfterRead = [
      entryWithUnread('done-unread', 'done', false) // Was unread, now read
    ]

    const inputAfterRead = {
      ...input,
      worktreeInfo: {
        host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents: agentsAfterRead }
      }
    }

    // Test at 299999ms (just before expiry) - should be visible
    const readAtJustBefore = NOW - 299999
    const inputJustBefore = {
      ...inputAfterRead,
      readGrace: { 'host:done-unread': readAtJustBefore }
    }
    const { sections: sectionsJustBefore } = buildAgentList(inputJustBefore, {
      view,
      hostFilter: null,
      query: ''
    })
    const rowsJustBefore = sectionsJustBefore.flatMap((s) =>
      s.rows.map((r) => r.key.slice('host:'.length))
    )
    expect(rowsJustBefore).toContain('done-unread')

    // Test at 300000ms (exact expiry) - should be hidden
    const readAtExpiry = NOW - 300000
    const inputAtExpiry = {
      ...inputAfterRead,
      readGrace: { 'host:done-unread': readAtExpiry }
    }
    const { sections: sectionsAtExpiry } = buildAgentList(inputAtExpiry, {
      view,
      hostFilter: null,
      query: ''
    })
    const rowsAtExpiry = sectionsAtExpiry.flatMap((s) =>
      s.rows.map((r) => r.key.slice('host:'.length))
    )
    expect(rowsAtExpiry).not.toContain('done-unread')
  })

  it('working session with both filters stays visible during grace period', () => {
    const view: AgentListView = { ...DEFAULT_AGENT_LIST_VIEW, workingOnly: true, unreadOnly: true }

    // A working session that was unread and is now read (but within grace period)
    const agentsAfterRead = [
      entryWithUnread('working-unread', 'working', false) // Was unread, now read, still working
    ]

    const inputAfterRead = {
      ...input,
      worktreeInfo: {
        host: { hostId: 'host', totalWorktrees: 1, activeCount: 1, agents: agentsAfterRead }
      }
    }

    // Within grace period
    const readAt = NOW - 60 * 1000 // 1 minute ago
    const inputWithGrace = {
      ...inputAfterRead,
      readGrace: { 'host:working-unread': readAt }
    }

    const { sections } = buildAgentList(inputWithGrace, { view, hostFilter: null, query: '' })
    const allRows = sections.flatMap((s) => s.rows.map((r) => r.key.slice('host:'.length)))

    // Should be visible due to both working status AND grace period
    expect(allRows).toContain('working-unread')
  })
})
