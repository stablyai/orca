import { describe, expect, it } from 'vitest'
import { formatWorktreePs } from './worktree-ps-format'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'

function row(
  overrides: Partial<RuntimeWorktreePsSummary> & { worktreeId: string; displayName: string }
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial rows are valid input to the formatter, which only reads provided fields.
  return {
    repoId: 'r',
    repo: 'repo',
    path: `/ws/${overrides.worktreeId}`,
    branch: 'main',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    workspaceStatus: 'idle',
    sortOrder: 0,
    agents: [],
    ...overrides
  } as RuntimeWorktreePsSummary
}

describe('worktree ps lineage across hosts with identical worktreeIds', () => {
  const localParent = row({
    worktreeId: 'r::/parent',
    displayName: 'LocalParent',
    childWorktreeIds: ['r::/child']
  })
  const localChild = row({
    worktreeId: 'r::/child',
    displayName: 'LocalChild',
    parentWorktreeId: 'r::/parent'
  })
  const remoteParent = row({
    worktreeId: 'r::/parent',
    displayName: 'RemoteParent',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired host's id is a branded string; the format only compares it.
    hostId: 'srv-9' as never,
    identity: {
      key: 'wt2:srv-9:inst-parent',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded id from the paired host; only compared for equality.
      executionHostId: 'srv-9' as never,
      instanceId: 'inst-parent'
    },
    childWorktreeIds: ['r::/child']
  })
  const remoteChild = row({
    worktreeId: 'r::/child',
    displayName: 'RemoteChild',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired host's id is a branded string; the format only compares it.
    hostId: 'srv-9' as never,
    identity: {
      key: 'wt2:srv-9:inst-child',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: branded id from the paired host; only compared for equality.
      executionHostId: 'srv-9' as never,
      instanceId: 'inst-child'
    },
    parentWorktreeId: 'r::/parent'
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches the annotated host-scope shape formatWorktreePs consumes.
  const annotated = {
    hostScope: { hostIds: [], omittedHostIds: [] },
    worktrees: [localParent, localChild, remoteParent, remoteChild],
    totalCount: 4,
    truncated: false,
    otherBots: []
  } as Parameters<typeof formatWorktreePs>[0]

  it('keeps lineage names on the owning host instead of aliasing same ids', () => {
    const text = formatWorktreePs(annotated, 1_000)
    const blocks = text.split('\n\n')
    const localParentBlock = blocks.find((b) => b.includes('LocalParent')) ?? ''
    const remoteParentBlock = blocks.find((b) => b.includes('RemoteParent')) ?? ''
    expect(localParentBlock).toContain('started 1 workspace: LocalChild')
    expect(localParentBlock).not.toContain('started 1 workspace: RemoteChild')
    expect(remoteParentBlock).toContain('started 1 workspace: RemoteChild')
  })

  it('names each child under its own parent', () => {
    const text = formatWorktreePs(annotated, 1_000)
    const blocks = text.split('\n\n')
    const localChildBlock = blocks.find((b) => b.startsWith('LocalChild')) ?? ''
    expect(localChildBlock).toContain('under LocalParent')
    expect(localChildBlock).not.toContain('under RemoteParent')
  })
})
