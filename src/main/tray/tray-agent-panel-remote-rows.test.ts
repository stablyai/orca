import { describe, expect, it } from 'vitest'
import { parseServerWorktreeRows } from './tray-agent-panel-remote-rows'

const LEAF = '0b6c3f2e-4d1a-4c7b-9e2f-1a2b3c4d5e6f'

function agent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    paneKey: `tab-1:${LEAF}`,
    parentPaneKey: null,
    state: 'working',
    updatedAt: 1_000,
    stateStartedAt: 900,
    toolName: 'Edit',
    toolInput: 'src/a.ts',
    interrupted: false,
    displayName: null,
    taskTitle: null,
    prompt: 'fix it',
    agentType: 'claude',
    ...overrides
  }
}

function worktree(agents: unknown[], overrides: Record<string, unknown> = {}): unknown {
  return {
    worktreeId: 'repo-1::/srv/repo',
    repoId: 'repo-1',
    hostId: 'local',
    repo: 'repo',
    branch: 'main',
    isArchived: false,
    displayName: 'repo',
    agents,
    ...overrides
  }
}

describe('parseServerWorktreeRows', () => {
  it('keeps only rows it can read, under the server host id, with local receipt clocks and mirrored keys', () => {
    const receipts = new Map()
    const [row, ...rest] = parseServerWorktreeRows(
      'env-1',
      [
        worktree([agent(), agent({ state: 'sleeping' }), { paneKey: 42 }]),
        worktree([], { worktreeId: 7 })
      ],
      receipts,
      50_000
    )
    expect(rest).toEqual([])
    expect(row.hostId).toBe('runtime:env-1')
    expect(row.agents).toHaveLength(1)
    const [parsed] = row.agents
    // Freshness must run from this desktop's receipt, never the server's clock.
    expect(parsed.mirroredEvidenceReceivedAt).toBe(50_000)
    // Reads of a server terminal are kept under the key this desktop mirrors it as.
    expect(parsed.localPaneKey).toBe(`web-terminal-tab-1:${LEAF}`)

    // The same evidence seen again keeps its first receipt, so a quiet pane still ages.
    const [again] = parseServerWorktreeRows('env-1', [worktree([agent()])], receipts, 90_000)
    expect(again.agents[0].mirroredEvidenceReceivedAt).toBe(50_000)
  })
})
