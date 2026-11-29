import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { SshTarget } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { visibleFolderWorkspace } from './orcad-source-visibility'

// An unreadable cutover journal keeps a fenced target's retained source hidden.
const userData = mkdtempSync(join(tmpdir(), 'orca-visibility-'))
mkdirSync(join(userData, 'orcad-migration-cutovers'))
writeFileSync(join(userData, 'orcad-migration-cutovers', 'unreadable.json'), 'not json')
afterAll(() => rmSync(userData, { recursive: true, force: true }))

const fencedTarget: SshTarget = {
  id: 'retained-source',
  label: 'retained',
  host: 'example.invalid',
  port: 22,
  username: 'user',
  orcadFence: { environmentId: 'env-1' }
}

function folder(id: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: id,
    folderPath: `/work/${id}`,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

// #52689: a review-note recovery read of one folder must not list or resolve the whole catalog.
describe('reading one visible folder', () => {
  it.each([100, 1000])('lists nothing with %i folders and a hidden source', (count) => {
    const rows = Array.from({ length: count }, (_, i) => folder(`folder-${i}`))
    const getFolderWorkspaces = vi.fn(() => rows)
    const store = {
      getFolderWorkspace: (id: string) => rows.find((row) => row.id === id),
      getFolderWorkspaces,
      getProjectGroups: () => [],
      getRepos: () => [],
      getSshTargets: () => [fencedTarget]
    }

    expect(visibleFolderWorkspace(store, 'folder-0', () => userData)?.id).toBe('folder-0')
    expect(getFolderWorkspaces).not.toHaveBeenCalled()
  })
})
