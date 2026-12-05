import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { resolveWorkspaceMembershipRoots } from '../../../shared/window-ownership/project-membership-roots'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'

describe('createRuntimeWindowOwnershipCatalog membership lineage keys', () => {
  it('resolves local worktree children whose workspaceLineage is keyed by worktree:<id> to their bot home', () => {
    const botHomeFolderId = 'fw-bot-catalog-1'
    const botHomeKey = folderWorkspaceKey(botHomeFolderId)
    const workerId = 'repo-a::/work/bot-worker-1'
    const workerRow: Worktree = {
      id: workerId,
      repoId: 'repo-a',
      hostId: LOCAL_EXECUTION_HOST_ID,
      path: '/work/bot-worker-1',
      head: 'abc123',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false,
      displayName: 'bot-worker-1',
      comment: '',
      linkedIssue: null,
      linkedLinearIssue: null,
      linkedPR: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      instanceId: 'inst-worker-1'
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getMembershipInput only calls the stubbed store methods below.
    const fakeStore = {
      getFolderWorkspaces: () => [
        {
          id: botHomeFolderId,
          name: 'Golden bot',
          folderPath: '/bots/golden-bot',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      getAllWorktreeLineage: () => ({}),
      getAllCrossStoreWorkspaceLineage: () => ({}),
      getAllWorkspaceLineage: () => ({
        [worktreeWorkspaceKey(workerId)]: {
          childWorkspaceKey: worktreeWorkspaceKey(workerId),
          childInstanceId: 'inst-worker-1',
          parentWorkspaceKey: botHomeKey,
          parentInstanceId: null,
          origin: 'manual' as const,
          capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
          createdAt: 1
        }
      })
    } as unknown as RuntimeStore

    const botHomeIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    const workerIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, workerId)
    const catalog = createRuntimeWindowOwnershipCatalog({
      getStore: () => fakeStore,
      getWorkspaceRows: () => null,
      getPairedServerRows: () => null,
      getCachedResolvedWorktrees: () => [],
      getPendingCreatedWorktrees: () => new Map([[workerIdentity, workerRow]]),
      getOwnInstallationId: () => 'install-local'
    })

    const roots = resolveWorkspaceMembershipRoots(
      catalog.getMembershipInput(),
      new Set([botHomeIdentity])
    )

    expect(roots.botHomeByIdentity.get(workerIdentity)).toBe(botHomeIdentity)
  })
})
