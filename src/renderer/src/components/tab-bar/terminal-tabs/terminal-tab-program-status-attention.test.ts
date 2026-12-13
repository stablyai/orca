import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { buildExplicitEntriesByTabId } from '../../../../../shared/sidebar-list/sorting/smart-attention'
import { resolveRecentWorkspaceTabStatus } from '@/lib/workspace/search/palette/recent-workspace-tab-rows'
import {
  resolveTerminalTabActivityStatus,
  resolveTerminalTabProgramProgress
} from './terminal-tab-activity-status'

const TAB_ID = 'tab-agy'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PANE_A = `${TAB_ID}:${LEAF_A}`
const PANE_B = `${TAB_ID}:${LEAF_B}`
const NOW = 10_000

function entry(
  paneKey: string,
  state: AgentStatusEntry['state'],
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    paneKey,
    state,
    prompt: '',
    updatedAt: NOW,
    stateStartedAt: NOW,
    stateHistory: [],
    agentType: 'antigravity',
    ...overrides
  }
}

function resolveTab(...entries: AgentStatusEntry[]) {
  const agentStatusByPaneKey = acceptedAgentStatuses(entries.map((item) => [item.paneKey, item]))
  const status = resolveTerminalTabActivityStatus({
    tab: { id: TAB_ID, title: 'Agent', launchAgent: 'antigravity' },
    agentStatusByPaneKey,
    ptyIdsByTabId: { [TAB_ID]: ['pty-1'] }
  })
  const progress = resolveTerminalTabProgramProgress({
    tabId: TAB_ID,
    status,
    agentStatusByPaneKey
  })
  return { status, progress }
}

function resolveRecentTab(...entries: AgentStatusEntry[]) {
  const agentStatusByPaneKey = acceptedAgentStatuses(entries.map((item) => [item.paneKey, item]))
  return resolveRecentWorkspaceTabStatus(
    {
      id: TAB_ID,
      worktreeId: 'wt-1',
      unifiedTabId: TAB_ID,
      terminalTab: { id: TAB_ID, title: 'Agent' },
      worktreeLastActivityAt: NOW
    },
    {
      entriesByTabId: buildExplicitEntriesByTabId(agentStatusByPaneKey),
      ptyIdsByTabId: { [TAB_ID]: ['pty-1'] },
      runtimePaneTitlesByTabId: {}
    },
    NOW
  )
}

describe('terminal tab status under OSC 7501 program-status attention', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows permission instead of working while a working hook row carries a blocked permission facet, and returns to working once cleared', () => {
    const blocked = entry(PANE_A, 'working', {
      toolName: 'run_command',
      programStatus: {
        state: 'blocked',
        kind: 'permission',
        message: 'Approve Bash: npm test',
        observedAt: NOW
      }
    })
    expect(resolveTab(blocked)).toEqual({ status: 'permission', progress: undefined })
    expect(resolveRecentTab(blocked)).toBe('permission')

    const resumed = entry(PANE_A, 'working', {
      toolName: 'run_command',
      programStatus: { state: 'working', observedAt: NOW + 1_000 }
    })
    expect(resolveTab(resumed)).toEqual({ status: 'working', progress: undefined })
    expect(resolveRecentTab(resumed)).toBe('working')
  })

  it('buckets determinate progress under permission for a working row with a blocked facet, and ignores a working sibling progress', () => {
    const blockedWithProgress = entry(PANE_A, 'working', {
      programStatus: { state: 'blocked', kind: 'permission', progress: 65, observedAt: NOW }
    })
    expect(resolveTab(blockedWithProgress)).toEqual({ status: 'permission', progress: 65 })

    const workingWithProgress = entry(PANE_A, 'working', {
      programStatus: { state: 'working', progress: 20, observedAt: NOW }
    })
    const blockedWithoutProgress = entry(PANE_B, 'working', {
      programStatus: { state: 'blocked', kind: 'permission', observedAt: NOW }
    })
    expect(resolveTab(workingWithProgress, blockedWithoutProgress)).toEqual({
      status: 'permission',
      progress: undefined
    })
  })

  it('keeps finished turns done for turn-scoped permission/question blocks, while promoting auth blocks', () => {
    const staleApprovalOnDone = entry(PANE_A, 'done', {
      programStatus: { state: 'blocked', kind: 'permission', observedAt: NOW }
    })
    expect(resolveTab(staleApprovalOnDone).status).toBe('done')
    expect(resolveRecentTab(staleApprovalOnDone)).toBe('done')

    const authOnDone = entry(PANE_A, 'done', {
      programStatus: {
        state: 'blocked',
        kind: 'auth',
        message: 'Sign in required',
        observedAt: NOW
      }
    })
    expect(resolveTab(authOnDone)).toEqual({ status: 'permission', progress: undefined })
    expect(resolveRecentTab(authOnDone)).toBe('permission')
  })

  it('does not promote stale or restoredUnconfirmed rows carrying a blocked facet', () => {
    const staleAt = NOW - AGENT_STATUS_STALE_AFTER_MS - 1
    const stale = entry(PANE_A, 'working', {
      updatedAt: staleAt,
      stateStartedAt: staleAt,
      programStatus: { state: 'blocked', kind: 'permission', observedAt: staleAt }
    })
    expect(resolveTab(stale).status).toBe('active')
    expect(resolveRecentTab(stale)).toBe('active')

    const restored = entry(PANE_A, 'working', {
      restoredUnconfirmed: true,
      programStatus: { state: 'blocked', kind: 'permission', observedAt: NOW }
    })
    expect(resolveTab(restored).status).toBe('active')
    expect(resolveRecentTab(restored)).toBe('active')
  })
})
