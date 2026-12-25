import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import { collectRuntimeWorktreePtyAgentSources } from './runtime-worktree-pty-agent-sources'

describe('worktree.ps sidebarStatus for sleeping panes', () => {
  afterEach(() => vi.useRealTimers())

  function runPs(
    status: RuntimeWorktreePsSummary['status'],
    hookSnapshots: AgentStatusIpcPayload[],
    liveTabIds: string[] = [],
    savedSleepPaneKeys?: ReadonlySet<string>
  ): RuntimeWorktreePsSummary {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row attachment reads only worktreeId, status, and agents.
    const summary = {
      worktreeId: 'repo::/w',
      status,
      liveTerminalCount: liveTabIds.length,
      agents: []
    } as unknown as RuntimeWorktreePsSummary
    const sources = collectRuntimeWorktreePtyAgentSources({
      hookSnapshots,
      savedSleepPaneKeys,
      mirroredWorktreeIdByTabId: new Map(hookSnapshots.map((row) => [row.tabId!, 'repo::/w'])),
      connectedPtyEvidence: {
        tabIds: new Set(liveTabIds),
        paneKeys: new Set(),
        ptyIdByTerminalHandle: new Map(),
        terminalHandleByPaneKey: new Map()
      },
      screenMayHoldDialog: () => false
    })
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([['repo::/w', summary]]),
      rowSources: new Map(sources.map((source) => [source.paneKey, source])),
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: () => summary
    })
    return summary
  }

  const snapshot = (
    tabId: string,
    overrides: Partial<AgentStatusIpcPayload> = {}
  ): AgentStatusIpcPayload => ({
    paneKey: `${tabId}:1`,
    tabId,
    worktreeId: 'repo::/w',
    connectionId: null,
    state: 'done',
    prompt: 'Finish',
    agentType: 'claude',
    stateStartedAt: 9_000,
    receivedAt: 10_000,
    ...overrides
  })

  it('keeps sleeping Done rows in agents while excluding them from sidebarStatus', () => {
    const slept = runPs('inactive', [snapshot('tab-1', { paneSleep: { ptyId: 'pty-1' } })])
    expect(slept.agents.map((row) => row.state)).toEqual(['done'])
    expect(slept.sidebarStatus).toBe('inactive')

    const savedSleep = runPs('inactive', [snapshot('tab-1')], [], new Set(['tab-1:1']))
    expect(savedSleep.agents.map((row) => row.state)).toEqual(['done'])
    expect(savedSleep.sidebarStatus).toBe('inactive')

    const awake = runPs('active', [snapshot('tab-1')], ['tab-1'])
    expect(awake.sidebarStatus).toBe('done')

    const mixed = runPs(
      'active',
      [snapshot('tab-1', { paneSleep: { ptyId: 'pty-1' } }), snapshot('tab-2')],
      ['tab-2']
    )
    expect(mixed.agents.map((row) => row.state)).toEqual(['done', 'done'])
    expect(mixed.sidebarStatus).toBe('done')
  })
})
