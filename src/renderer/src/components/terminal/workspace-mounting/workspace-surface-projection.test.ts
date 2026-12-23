import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { projectWorkspaceSurfaces } from './workspace-surface-projection'

const SHARED = folderWorkspaceKey('shared')
// One folder id on two hosts with different paths (STA-4343).
const HOST_A_ROW = {
  id: 'shared',
  folderPath: '/host-a/project',
  executionHostId: 'runtime:a' as const
}
const HOST_B_ROW = {
  id: 'shared',
  folderPath: '/host-b/project',
  executionHostId: 'runtime:b' as const
}

function folderSurfacePath(
  folderWorkspaces: readonly {
    id: string
    folderPath: string
    executionHostId?: ExecutionHostId
  }[],
  pinnedHostId?: ExecutionHostId
) {
  return projectWorkspaceSurfaces({
    worktreesById: new Map(),
    folderWorkspaces,
    activeWorkspaceId: null,
    activeWorkspaceResolvedHostId: null,
    gridViewFolderHostIdById: pinnedHostId ? new Map([[SHARED, pinnedHostId]]) : undefined
  }).find((surface) => surface.id === SHARED)?.path
}

describe('projectWorkspaceSurfaces', () => {
  it("keeps a grid view folder member on its own host's path", () => {
    expect(folderSurfacePath([HOST_A_ROW, HOST_B_ROW])).toBe('/host-a/project')
    expect(folderSurfacePath([HOST_A_ROW, HOST_B_ROW], 'runtime:b')).toBe('/host-b/project')
  })

  it("never lets another host's copy stand in for a member whose pinned host dropped it", () => {
    expect(folderSurfacePath([HOST_A_ROW], 'runtime:b')).toBeUndefined()
    // A folder listed on one host without a stamp keeps its surface whatever host was remembered.
    expect(folderSurfacePath([{ id: 'shared', folderPath: '/only' }], 'local')).toBe('/only')
  })
})
