import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  parseGridViewFolderHostsKey,
  selectGridViewFolderHostsKey
} from './grid-view-folder-surface-hosts'

const FOLDER = folderWorkspaceKey('shared')
const GIT = 'repo::/work/git'

function hostsFor(activeWorktreeId: string | null) {
  return parseGridViewFolderHostsKey(
    selectGridViewFolderHostsKey({
      activeWorktreeId,
      workspaceGridViewMemberIds: [FOLDER, GIT],
      workspaceGridViewHostIdById: { [FOLDER]: 'runtime:b', [GIT]: 'runtime:a' }
    })
  )
}

describe('selectGridViewFolderHostsKey', () => {
  it("keeps a folder member's host while it stays mounted, on screen or not", () => {
    expect(hostsFor(GIT)?.get(FOLDER)).toBe('runtime:b')
    // A workspace outside the grid view is active; the member is hidden but still mounted.
    expect(hostsFor('repo::/work/outside')?.get(FOLDER)).toBe('runtime:b')
    // The active member resolves its own host, and git ids never collide on paths.
    expect(hostsFor(FOLDER)).toBeUndefined()
  })
})
