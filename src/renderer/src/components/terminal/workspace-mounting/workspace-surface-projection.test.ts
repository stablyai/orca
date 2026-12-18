import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { projectWorkspaceSurfaces } from './workspace-surface-projection'

// One folder id on two hosts with different paths (STA-4343).
const FOLDER_ROWS = [
  { id: 'shared', folderPath: '/host-a/project', executionHostId: 'runtime:a' as const },
  { id: 'shared', folderPath: '/host-b/project', executionHostId: 'runtime:b' as const }
]

function folderSurfacePath(
  gridViewFolderHostIdById?: ReadonlyMap<string, 'runtime:a' | 'runtime:b'>
) {
  return projectWorkspaceSurfaces({
    worktreesById: new Map(),
    folderWorkspaces: FOLDER_ROWS,
    activeWorkspaceId: null,
    activeWorkspaceResolvedHostId: null,
    gridViewFolderHostIdById
  }).find((surface) => surface.id === folderWorkspaceKey('shared'))?.path
}

describe('projectWorkspaceSurfaces', () => {
  it("keeps a grid view folder member on its own host's path", () => {
    expect(folderSurfacePath()).toBe('/host-a/project')
    expect(folderSurfacePath(new Map([[folderWorkspaceKey('shared'), 'runtime:b']]))).toBe(
      '/host-b/project'
    )
  })
})
