import { expect, it } from 'vitest'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeLineageGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { resolveChildWorkspacesToggleGroupKey } from './child-workspaces-toggle-target'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller gives every field the resolver reads.
const partial = <T>(value: object): T => value as T

it('resolves a folder workspace chip from the folder itself and from its child worktree', () => {
  const folder = { id: 'f1', projectGroupId: 'g1', name: 'F', folderPath: '/f' }
  const child = { id: 'r::/c', repoId: 'r', hostId: 'local', instanceId: 'c1', isArchived: false }
  const chip = getWorktreeLineageGroupKey(getFolderWorkspaceWorktree(partial(folder)))
  for (const activeWorktreeId of ['folder:f1', child.id]) {
    const state = partial<Parameters<typeof resolveChildWorkspacesToggleGroupKey>[0]>({
      activeWorktreeId,
      activeWorkspaceExecutionHostId: 'local',
      folderWorkspaces: [folder],
      worktreesByRepo: { r: [child] },
      worktreeLineageById: {},
      workspaceLineageByChildKey: {
        [`worktree:${child.id}`]: { parentWorkspaceKey: 'folder:f1', childInstanceId: 'c1' }
      }
    })
    const doc = partial<Document>({ querySelectorAll: () => ({ length: 0, item: () => null }) })
    expect(resolveChildWorkspacesToggleGroupKey(state, new Set([chip]), doc)).toBe(chip)
  }
})
