import { describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import {
  getIndexedFolderWorkspaceInstanceIds,
  invalidateWorktreeMetaStructureIndex,
  trackIndexedWorktreeMetaRecord
} from './worktree-meta-structure-index'
import { buildRuntimeWorktreePsSummaries } from '../../../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import { createRuntimeWorktreePsSummaryLookup } from '../../../runtime/workspaces/process-listing/runtime-worktree-summary-paths'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../../runtime/workspaces/catalog/runtime-worktree-path-identity'

const baseMeta: WorktreeMeta = {
  displayName: 'ws',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

describe('worktree-meta-structure-index and catalog fast paths', () => {
  it('indexes every separator occurrence so folder roots containing ::workspace: keep their instances', () => {
    const worktreeMeta: Record<string, WorktreeMeta> = {
      'repo-1::/tmp/a::workspace:b::workspace:inst-1': baseMeta,
      'repo-1::/tmp/plain::workspace:inst-2': baseMeta
    }
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toBeNull()

    trackIndexedWorktreeMetaRecord(worktreeMeta)
    expect(
      getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/a::workspace:b')
    ).toEqual(['repo-1::/tmp/a::workspace:b::workspace:inst-1'])
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toEqual([
      'repo-1::/tmp/plain::workspace:inst-2'
    ])

    worktreeMeta['repo-1::/tmp/plain::workspace:inst-3'] = baseMeta
    invalidateWorktreeMetaStructureIndex(worktreeMeta)
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toEqual([
      'repo-1::/tmp/plain::workspace:inst-2',
      'repo-1::/tmp/plain::workspace:inst-3'
    ])
  })

  it('matches encodeURIComponent across ASCII and non-ASCII worktree identities', () => {
    const cases = [
      {
        worktreeId: 'r::/a',
        executionHostId: 'local',
        instanceId: '550e8400-e29b-41d4-a716-446655440000'
      },
      {
        worktreeId: 'r::/b',
        executionHostId: 'ssh:host-1.example_2~a',
        instanceId: 'id with spaces/日本語'
      }
    ] as const
    for (const ref of cases) {
      expect(canonicalWorktreeIdentity(ref)).toBe(
        `wt2:${encodeURIComponent(ref.executionHostId)}:${encodeURIComponent(ref.instanceId)}`
      )
    }
  })

  it('skips full-host metadata cloning and bot lineage graph in ps summaries, and defers pathIndex until miss', () => {
    const getAllWorktreeMetaForHost = vi.fn(() => ({}))
    const peekWorktreeMetaForHost = vi.fn(() => baseMeta)
    const getAllWorkspaceLineage = vi.fn(() => ({}))
    const partialStore = {
      getRepos: () => [{ id: 'r1', path: '/tmp/r1', displayName: 'r1', kind: 'git' }],
      getBots: () => [],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getGitHubCache: () => ({ pr: {}, issues: {} }),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost,
      peekWorktreeMetaForHost,
      getAllWorkspaceLineage,
      getAllCrossStoreWorkspaceLineage: () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements all RuntimeStore methods read by buildRuntimeWorktreePsSummaries
    const store = partialStore as unknown as RuntimeStore

    const resolved: ResolvedWorktree[] = [
      {
        id: 'r1::/tmp/r1',
        repoId: 'r1',
        hostId: 'local',
        path: '/tmp/r1',
        head: 'abc',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true,
        displayName: 'r1',
        displayNameMode: 'automatic',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        linkedLinearIssueWorkspaceId: null,
        linkedLinearIssueOrganizationUrlKey: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        workspaceStatus: 'backlog',
        parentWorktreeId: null,
        childWorktreeIds: [],
        lineage: null,
        git: {
          path: '/tmp/r1',
          head: 'abc',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      }
    ]

    const summaries = buildRuntimeWorktreePsSummaries({
      store,
      resolvedWorktrees: resolved,
      platformByRepoId: new Map([['r1', 'linux']])
    })
    expect(summaries.size).toBe(1)
    expect(getAllWorktreeMetaForHost).not.toHaveBeenCalled()
    expect(peekWorktreeMetaForHost).toHaveBeenCalledTimes(1)

    const buildPathIndex = vi.fn(() => ({
      platformByRepoId: new Map<string, NodeJS.Platform>([['r1', 'linux']]),
      posixAbsolute: new Map(),
      posixRelative: new Map(),
      windows: new Map(),
      windowsAbsolute: new Map()
    }))
    const lookup = createRuntimeWorktreePsSummaryLookup(summaries, buildPathIndex)
    expect(lookup('r1::/tmp/r1', 'local')?.worktreeId).toBe('r1::/tmp/r1')
    expect(buildPathIndex).not.toHaveBeenCalled()
    lookup('r1::/tmp/missing', 'local')
    expect(buildPathIndex).toHaveBeenCalledTimes(1)
  })
})
