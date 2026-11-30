import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  activityInboxKind,
  hasActivityInboxAgentAttention,
  isActivityInboxToDo
} from './activity-inbox'
import { activityInboxItemAskLine } from './activity-inbox-entries'
import { getActivityThreadStatusPreview } from '@/lib/workspace/activity/activity-thread-display'

const NOW = 1_000_000

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: '',
    updatedAt: NOW,
    stateStartedAt: NOW - 1000,
    agentType: 'claude',
    paneKey: 'tab-1:leaf-1',
    terminalTitle: 'claude',
    stateHistory: [],
    ...overrides
  }
}

function source(
  entries: Record<string, AgentStatusEntry>,
  {
    acked = {},
    rows = Object.keys(entries),
    runtimeOrchestration
  }: {
    acked?: Record<string, number>
    rows?: string[]
    runtimeOrchestration?: AppState['runtimeAgentOrchestrationByPaneKey']
  } = {}
): Parameters<typeof hasActivityInboxAgentAttention>[0] {
  const map = new Map(Object.entries(entries))
  const statuses = Object.assign(map, {
    projection: { rowWorktree: (paneKey: string) => (rows.includes(paneKey) ? 'wt' : null) }
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only entries(), get() and projection.rowWorktree.
    agentStatusByPaneKey: statuses as unknown as AppState['agentStatusByPaneKey'],
    migrationUnsupportedByPtyId: {},
    acknowledgedAgentsByPaneKey: acked,
    activityClearedAtByPaneKey: {},
    ...(runtimeOrchestration ? { runtimeAgentOrchestrationByPaneKey: runtimeOrchestration } : {})
  }
}

describe('hasActivityInboxAgentAttention', () => {
  it('lights for a fresh waiting or blocked agent', () => {
    expect(hasActivityInboxAgentAttention(source({ a: entry({ state: 'waiting' }) }), NOW)).toBe(
      true
    )
    expect(hasActivityInboxAgentAttention(source({ a: entry({ state: 'blocked' }) }), NOW)).toBe(
      true
    )
  })

  it('stays dark for running work, which is progress and not news', () => {
    const working = entry({ state: 'working', stateStartedAt: NOW - 10 })
    expect(hasActivityInboxAgentAttention(source({ a: working }, { acked: { a: NOW } }), NOW)).toBe(
      false
    )
  })

  it('lights for an unread outcome and clears once it is read', () => {
    expect(hasActivityInboxAgentAttention(source({ a: entry() }), NOW)).toBe(true)
    expect(hasActivityInboxAgentAttention(source({ a: entry() }, { acked: { a: NOW } }), NOW)).toBe(
      false
    )
  })

  it('goes dark once a new turn starts, as the row leaves the list', () => {
    const working = entry({
      state: 'working',
      stateStartedAt: NOW - 10,
      stateHistory: [{ state: 'done', prompt: '', startedAt: NOW - 500 }]
    })
    expect(
      hasActivityInboxAgentAttention(source({ a: working }, { acked: { a: NOW - 1000 } }), NOW)
    ).toBe(false)
  })

  it('ignores a dispatched child worker', () => {
    const child = entry({ orchestration: { taskId: 't', dispatchId: 'd' } })
    expect(hasActivityInboxAgentAttention(source({ a: child }), NOW)).toBe(false)
  })

  it('stays dark for a cancelled turn, which the list shows as Interrupted and never lists', () => {
    const cancelled = entry({ interrupted: true })
    expect(hasActivityInboxAgentAttention(source({ a: cancelled }), NOW)).toBe(false)
  })

  it('lights for an unread failed main agent even while its row is still live, as the list lists it', () => {
    const failed = entry({
      state: 'working',
      stateStartedAt: NOW - 10,
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 10 }
    })
    expect(hasActivityInboxAgentAttention(source({ a: failed }), NOW)).toBe(true)
    expect(hasActivityInboxAgentAttention(source({ a: failed }, { acked: { a: NOW } }), NOW)).toBe(
      false
    )
  })

  it('ignores a migration-blocked pane with no Activity row or belonging to a child worker', () => {
    const blocked: Parameters<typeof hasActivityInboxAgentAttention>[0] = {
      ...source({}),
      migrationUnsupportedByPtyId: {
        pty: {
          ptyId: 'pty',
          paneKey: 'gone:leaf',
          reason: 'legacy-numeric-pane-key',
          source: 'local',
          updatedAt: NOW
        }
      }
    }
    expect(hasActivityInboxAgentAttention(blocked, NOW)).toBe(false)

    const childBlocked: Parameters<typeof hasActivityInboxAgentAttention>[0] = {
      ...source(
        {
          'child:leaf': entry({
            paneKey: 'child:leaf',
            orchestration: { taskId: 't', dispatchId: 'd' }
          })
        },
        { rows: ['child:leaf'] }
      ),
      migrationUnsupportedByPtyId: {
        pty: {
          ptyId: 'pty',
          paneKey: 'child:leaf',
          reason: 'legacy-numeric-pane-key',
          source: 'local',
          updatedAt: NOW
        }
      }
    }
    expect(hasActivityInboxAgentAttention(childBlocked, NOW)).toBe(false)

    const runtimeChildBlocked: Parameters<typeof hasActivityInboxAgentAttention>[0] = {
      ...source(
        {},
        {
          rows: ['child:leaf'],
          runtimeOrchestration: { 'child:leaf': { taskId: 't', dispatchId: 'd' } }
        }
      ),
      migrationUnsupportedByPtyId: {
        pty: {
          ptyId: 'pty',
          paneKey: 'child:leaf',
          reason: 'legacy-numeric-pane-key',
          source: 'local',
          updatedAt: NOW
        }
      }
    }
    expect(hasActivityInboxAgentAttention(runtimeChildBlocked, NOW)).toBe(false)
  })

  it("stays dark for a bot's finished turn but lights for a bot waiting on you", () => {
    const isBotWorkspace = (worktreeId: string): boolean => worktreeId === 'wt'
    expect(hasActivityInboxAgentAttention(source({ a: entry() }), NOW, isBotWorkspace)).toBe(false)
    expect(
      hasActivityInboxAgentAttention(
        source({ a: entry({ state: 'waiting' }) }),
        NOW,
        isBotWorkspace
      )
    ).toBe(true)
    // A bot's failure still lights it: only you can fix it.
    const failed = entry({
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000 }
    })
    expect(hasActivityInboxAgentAttention(source({ a: failed }), NOW, isBotWorkspace)).toBe(true)
    // Your own agent's finished turn still lights it.
    expect(hasActivityInboxAgentAttention(source({ a: entry() }), NOW, () => false)).toBe(true)
  })

  it('keeps a live question lit until it is answered, read or not', () => {
    const waiting = entry({ state: 'waiting', stateStartedAt: NOW - 100 })
    expect(
      hasActivityInboxAgentAttention(source({ a: waiting }, { acked: { a: NOW - 50 } }), NOW)
    ).toBe(true)
    const asksAgain = entry({ state: 'waiting', stateStartedAt: NOW - 10 })
    expect(
      hasActivityInboxAgentAttention(source({ a: asksAgain }, { acked: { a: NOW - 50 } }), NOW)
    ).toBe(true)
  })

  it('ignores panes with no Activity row', () => {
    expect(hasActivityInboxAgentAttention(source({ a: entry() }, { rows: [] }), NOW)).toBe(false)
  })

  it('ignores a session boundary, which has no row to clear', () => {
    expect(
      hasActivityInboxAgentAttention(source({ a: entry({ sessionBoundary: true }) }), NOW)
    ).toBe(false)
  })
})

function thread(overrides: Partial<AgentPaneThread>): AgentPaneThread {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activityInboxKind reads migration and the status fields only.
  return { paneKey: 'a', unread: false, ...overrides } as AgentPaneThread
}

describe('activityInboxKind', () => {
  it('leaves running work out, even with an unread outcome from an earlier turn', () => {
    const working = {
      currentAgentState: 'working' as const,
      currentAgentEntry: entry({ state: 'working' })
    }
    expect(activityInboxKind(thread(working))).toBeNull()
    expect(activityInboxKind(thread({ ...working, unread: true }))).toBeNull()
  })

  it('lists an agent waiting on you as an ask', () => {
    expect(
      activityInboxKind(
        thread({ currentAgentState: 'waiting', currentAgentEntry: entry({ state: 'waiting' }) })
      )
    ).toBe('ask')
  })

  it('drops a stale wait you have read, and keeps one you have not', () => {
    const stale = { paneEntry: entry({ state: 'waiting' }) }
    expect(activityInboxKind(thread(stale))).toBeNull()
    expect(activityInboxKind(thread({ ...stale, unread: true }))).toBe('ask')
  })

  it('lists a finished turn as an outcome', () => {
    expect(activityInboxKind(thread({ paneEntry: entry({ state: 'done' }) }))).toBe('outcome')
  })

  it('never lists a dispatched child worker', () => {
    const orchestration = { taskId: 't', dispatchId: 'd' }
    expect(
      activityInboxKind(
        thread({
          currentAgentState: 'waiting',
          currentAgentEntry: entry({ state: 'waiting', orchestration })
        })
      )
    ).toBeNull()
  })

  it('lists a blocked migration as an ask', () => {
    expect(activityInboxKind(thread({ migrationUnsupportedPtyId: 'pty' }))).toBe('ask')
  })
})

describe('isActivityInboxToDo', () => {
  it('is an agent blocked on you now, read or not', () => {
    const waiting = {
      currentAgentState: 'waiting' as const,
      currentAgentEntry: entry({ state: 'waiting' })
    }
    expect(isActivityInboxToDo(thread(waiting))).toBe(true)
    expect(isActivityInboxToDo(thread({ ...waiting, unread: true }))).toBe(true)
  })

  it('is news, not a to-do, once its agent went quiet or finished', () => {
    expect(
      isActivityInboxToDo(thread({ paneEntry: entry({ state: 'waiting' }), unread: true }))
    ).toBe(false)
    expect(isActivityInboxToDo(thread({ paneEntry: entry({ state: 'done' }), unread: true }))).toBe(
      false
    )
  })

  it('keeps a pane that must be restarted until it is', () => {
    expect(isActivityInboxToDo(thread({ migrationUnsupportedPtyId: 'pty-1' }))).toBe(true)
  })
})

describe('activity inbox plain-text previews', () => {
  it('keeps precomputed item gists and agent previews intact without double-stripping inline code', () => {
    expect(
      activityInboxItemAskLine({
        question: { eventId: 'evt-1', text: 'Keep `**glob**`?', gist: 'Keep **glob**?' }
      })
    ).toBe('Keep **glob**?')
    expect(
      activityInboxItemAskLine({
        question: { eventId: 'evt-2', text: '## **Check** *italic* and `**glob**`' }
      })
    ).toBe('Check italic and **glob**')
    expect(
      getActivityThreadStatusPreview(
        entry({
          state: 'done',
          lastAssistantMessage: '**Ready** — keep `**glob**`',
          lastAssistantMessagePreview: 'Ready — keep **glob**'
        }),
        'done'
      )
    ).toBe('Ready — keep **glob**')
    expect(
      getActivityThreadStatusPreview(
        entry({
          state: 'done',
          lastAssistantMessage: '## **Ready** — *check* `**glob**`'
        }),
        'done'
      )
    ).toBe('Ready — check **glob**')
    expect(
      getActivityThreadStatusPreview(
        entry({
          state: 'done',
          prompt: 'Did tests pass?',
          lastAssistantMessage: '**Yes**',
          lastAssistantMessagePreview: 'Yes'
        }),
        'done'
      )
    ).toBe('Yes')
    expect(
      getActivityThreadStatusPreview(
        entry({
          state: 'done',
          prompt: 'Did tests pass?',
          lastAssistantMessage: 'Yes',
          lastAssistantMessagePreview: 'Yes'
        }),
        'done'
      )
    ).toBe('')
  })
})
