import { expect, it } from 'vitest'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeLineageGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { useAppStore } from '@/store/index'
import {
  getRenderedLineageChipKeys,
  resolveChildWorkspacesToggleGroupKey
} from './child-workspaces-toggle-target'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller gives every field the resolver reads.
const partial = <T>(value: object): T => value as T

it('resolves a folder workspace chip from the folder itself and from its child worktree', () => {
  const folder = { id: 'f1', projectGroupId: 'g1', name: 'F', folderPath: '/f' }
  const child = { id: 'r::/c', repoId: 'r', hostId: 'local', instanceId: 'c1', isArchived: false }
  // A paired server activates its SSH child under the server's host id.
  const relayed = { ...child, hostId: 'ssh:box', runtimeOwnerEnvironmentId: 'hub' }
  const hubFolder = { ...folder, executionHostId: 'runtime:hub' }
  for (const [activeWorktreeId, hostId, row, parent] of [
    ['folder:f1', 'local', child, folder],
    [child.id, 'local', child, folder],
    [child.id, 'runtime:hub', relayed, hubFolder]
  ] as const) {
    const chip = getWorktreeLineageGroupKey(getFolderWorkspaceWorktree(partial(parent)))
    const state = partial<Parameters<typeof resolveChildWorkspacesToggleGroupKey>[0]>({
      activeWorktreeId,
      activeWorkspaceExecutionHostId: hostId,
      folderWorkspaces: [parent],
      worktreesByRepo: { r: [row] },
      worktreeLineageById: {},
      workspaceLineageByChildKey: {
        [`worktree:${child.id}`]: { parentWorkspaceKey: 'folder:f1', childInstanceId: 'c1' }
      }
    })
    const doc = partial<Document>({ querySelectorAll: () => ({ length: 0, item: () => null }) })
    expect(resolveChildWorkspacesToggleGroupKey(state, new Set([chip]), doc)).toBe(chip)
  }
})

it('keeps a chip only the pinned copy shows while the sidebar is closed', () => {
  const row = { repoId: 'r', hostId: 'local', isPinned: true, isArchived: false, path: '/p' }
  const parent = { ...row, id: 'r::/p', instanceId: 'p1', workspaceStatus: 'in-review' }
  const child = { ...row, id: 'r::/c', instanceId: 'c1', workspaceStatus: 'in-progress' }
  const link = { worktreeId: child.id, worktreeInstanceId: 'c1', parentWorktreeId: parent.id }
  const state = useAppStore.getState()
  useAppStore.setState(
    partial({
      repos: [{ id: 'r', path: '/r', displayName: 'r' }],
      worktreesByRepo: { r: [parent, child] },
      worktreeLineageById: { [child.id]: { ...link, parentWorktreeInstanceId: 'p1' } },
      groupBy: 'workspace-status',
      settings: { ...state.settings, showPinnedWorktreesInGroups: true }
    })
  )
  const chip = getWorktreeLineageGroupKey(partial(parent))
  expect(getRenderedLineageChipKeys(useAppStore.getState(), new Map())).toContain(chip)
})
