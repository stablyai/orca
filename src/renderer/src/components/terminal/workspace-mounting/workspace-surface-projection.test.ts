import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { projectWorkspaceSurfaces } from './workspace-surface-projection'

describe('projectWorkspaceSurfaces', () => {
  it('gives an awaited folder an empty path, replacing another host row and appending last among folders', () => {
    const twinId = '22222222-3333-4444-8555-666666666666'
    const twinKey = folderWorkspaceKey(twinId)
    const otherId = '11111111-3333-4444-8555-666666666666'
    const otherKey = folderWorkspaceKey(otherId)
    const awaitedId = '33333333-3333-4444-8555-666666666666'
    const awaitedKey = folderWorkspaceKey(awaitedId)
    const worktreesById = new Map([['repo::/wt', { path: '/wt' }]])
    const folderWorkspaces: {
      id: string
      folderPath: string
      connectionId: null
      executionHostId: ExecutionHostId
    }[] = [
      {
        id: otherId,
        folderPath: '/local/other',
        connectionId: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        id: twinId,
        folderPath: '/local/twin',
        connectionId: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    ]

    expect(
      projectWorkspaceSurfaces({
        worktreesById,
        folderWorkspaces,
        activeWorkspaceId: twinKey,
        activeWorkspaceResolvedHostId: 'runtime:paired-box',
        awaitedFolderId: twinKey
      })
    ).toEqual([
      { id: 'repo::/wt', path: '/wt' },
      { id: otherKey, path: '/local/other' },
      { id: twinKey, path: '' }
    ])

    expect(
      projectWorkspaceSurfaces({
        worktreesById,
        folderWorkspaces,
        activeWorkspaceId: awaitedKey,
        activeWorkspaceResolvedHostId: 'runtime:paired-box',
        awaitedFolderId: awaitedKey
      })
    ).toEqual([
      { id: 'repo::/wt', path: '/wt' },
      { id: otherKey, path: '/local/other' },
      { id: twinKey, path: '/local/twin' },
      { id: awaitedKey, path: '' }
    ])
  })
})
