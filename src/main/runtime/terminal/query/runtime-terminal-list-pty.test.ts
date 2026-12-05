import { expect, it, vi } from 'vitest'
import { TerminalListParams } from '../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { RuntimeTerminalList } from './runtime-terminal-list'

it('filters by exact PTY before pagination, including when the page would otherwise omit it', async () => {
  const terminals = ['first', 'second'].map((id) => ({
    handle: `term_${id}`,
    ptyId: `pty-${id}`,
    worktreeId: 'workspace',
    connected: true
  }))
  const list = new RuntimeTerminalList({
    getGraphEpoch: () => null,
    getResolvedCache: () => null,
    getWorktreeMap: async () => new Map(),
    refreshPtys: async () => null,
    getPtys: vi.fn().mockReturnValue(terminals),
    buildPtySummary: vi.fn().mockImplementation((pty) => pty),
    getSnapshots: () => new Map(),
    buildHostScope: () => ({ hostIds: [], omittedHostIds: [] }),
    getTopologyRevision: () => 0,
    getLeaves: vi.fn(),
    buildLeafSummary: vi.fn(),
    getExplicitWorktreeId: vi.fn(),
    buildWorktreeFromId: vi.fn(),
    resolveWorktree: vi.fn(),
    listKnownWorktrees: vi.fn(),
    alternateScreenGridPreview: vi.fn(),
    getTabTitle: vi.fn(),
    assertGraphEpoch: vi.fn(),
    isSleptAgentLeaf: vi.fn(),
    unmountedSleptAgents: vi.fn()
  })
  const params = TerminalListParams.parse({
    ptyId: 'pty-second',
    limit: 1,
    includeVisualLayouts: false
  })
  const page = await list.list(undefined, params.limit!, params)
  expect(page).toMatchObject({
    totalCount: 1,
    truncated: false,
    terminals: [{ ptyId: 'pty-second' }]
  })
})
