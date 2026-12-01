import { describe, expect, it } from 'vitest'
import { findAgentSwitchBlocker, type AgentSwitchRow } from './branch-switch-agent-blocker'

const NOW = 1_700_000_000_000

function makeRow(overrides: Partial<AgentSwitchRow> = {}): AgentSwitchRow {
  return {
    paneKey: 'pane-1',
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    state: 'working',
    agentType: 'claude',
    receivedAt: NOW - 1_000,
    ...overrides
  }
}

async function runBlocker(
  row: AgentSwitchRow,
  probeResult: 'live' | 'exited' | null = 'live'
): Promise<string | null> {
  return findAgentSwitchBlocker({
    checkoutPath: '/repo/worktree',
    readRows: () => [row],
    readPaneRows: (paneKey) => (paneKey === row.paneKey ? [row] : []),
    pathOfWorktree: (id) => (id === 'wt-1' ? '/repo/worktree' : undefined),
    buildTerminalLiveness: () => () => true,
    probeProcess: async () => probeResult,
    now: () => NOW
  })
}

describe('findAgentSwitchBlocker', () => {
  it('returns state-specific blocker messages for working, monitoring, waiting, and stale live processes', async () => {
    expect(await runBlocker(makeRow({ state: 'working' }))).toBe(
      'Wait for Claude to finish before switching branches.'
    )

    expect(await runBlocker(makeRow({ state: 'working', workingMode: 'monitoring' }))).toBe(
      "Stop or wait for Claude's background task before switching branches."
    )

    expect(await runBlocker(makeRow({ state: 'waiting' }))).toBe(
      'Answer or dismiss Claude before switching branches.'
    )

    expect(
      await runBlocker(makeRow({ state: 'working', receivedAt: NOW - 24 * 60 * 60 * 1000 }), 'live')
    ).toBe('Exit Claude before switching branches.')
  })
})
