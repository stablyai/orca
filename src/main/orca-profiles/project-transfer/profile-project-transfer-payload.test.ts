import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import { normalizeProfileProjectState } from './profile-project-state-file'
import { createTransferPayload } from './profile-project-transfer-payload'

function repo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '#000000', addedAt: 1 }
}

function workspaceLineage(
  childKey: WorkspaceLineage['childWorkspaceKey'],
  childInstanceId: string,
  parentKey: WorkspaceLineage['parentWorkspaceKey'],
  parentInstanceId: string
): WorkspaceLineage {
  return {
    childWorkspaceKey: childKey,
    childInstanceId,
    parentWorkspaceKey: parentKey,
    parentInstanceId,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 10
  }
}

describe('createTransferPayload', () => {
  it("carries the project's workspace lineage when the repo id is unchanged", () => {
    const nested = workspaceLineage(
      'worktree:repo-1::/repo/feature',
      'feature-instance',
      'worktree:repo-1::/repo/main',
      'main-instance'
    )
    const underFolder = workspaceLineage(
      'worktree:repo-1::/repo/feature2',
      'feature2-instance',
      'folder:fw-1',
      'fw-1'
    )
    const unrelated = workspaceLineage(
      'worktree:repo-10::/other/feature',
      'other-feature-instance',
      'worktree:repo-10::/other/main',
      'other-main-instance'
    )
    const sourceRepo = repo('repo-1', '/repo')
    const sourceState = normalizeProfileProjectState({
      repos: [sourceRepo, repo('repo-10', '/other')],
      workspaceLineageByChildKey: {
        [nested.childWorkspaceKey]: nested,
        [underFolder.childWorkspaceKey]: underFolder,
        [unrelated.childWorkspaceKey]: unrelated
      }
    })

    const payload = createTransferPayload({
      sourceState,
      sourceRepo,
      targetRepo: sourceRepo,
      targetSettings: sourceState.settings,
      includeSessions: true
    })

    expect(payload.workspaceLineageByChildKey).toEqual({
      [nested.childWorkspaceKey]: nested,
      [underFolder.childWorkspaceKey]: underFolder
    })
  })
})
