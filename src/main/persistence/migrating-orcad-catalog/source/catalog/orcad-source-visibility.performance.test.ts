import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { SshTarget } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { visibleFolderWorkspace } from './orcad-source-visibility'
import { runtimeVisibleFolderWorkspace } from '../../../../runtime/workspaces/catalog/runtime-visible-catalog'

// An unreadable cutover journal keeps a fenced target's retained source hidden.
const userData = mkdtempSync(join(tmpdir(), 'orca-visibility-'))
mkdirSync(join(userData, 'orcad-migration-cutovers'))
writeFileSync(join(userData, 'orcad-migration-cutovers', 'unreadable.json'), 'not json')
afterAll(() => rmSync(userData, { recursive: true, force: true }))

const fencedTarget = (id: string): SshTarget => ({
  id,
  label: id,
  host: 'example.invalid',
  port: 22,
  username: 'user',
  orcadFence: { environmentId: 'env-1' }
})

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

// #52689: a review-note recovery read of one folder must not list the catalog or read unrelated sources' journals.
describe('reading one visible folder', () => {
  it.each([10, 100])('does no catalog or journal work for %i unrelated hidden sources', (count) => {
    const rows = Array.from({ length: count * 10 }, (_, i) => folder(`folder-${i}`))
    const getFolderWorkspaces = vi.fn(() => rows)
    const journalReads = vi.fn(() => userData)
    const getProjectGroups = vi.fn(() => [])
    const getRepos = vi.fn(() => [])
    const store = {
      getFolderWorkspace: (id: string) => rows.find((row) => row.id === id),
      getFolderWorkspaces,
      getProjectGroup: () => undefined,
      getProjectGroups,
      getRepos,
      getSshTargets: () => Array.from({ length: count }, (_, i) => fencedTarget(`source-${i}`))
    }

    expect(visibleFolderWorkspace(store, 'folder-0', journalReads)?.id).toBe('folder-0')
    expect(getFolderWorkspaces).not.toHaveBeenCalled()
    expect(journalReads).not.toHaveBeenCalled()
    expect(getProjectGroups).not.toHaveBeenCalled()
    expect(getRepos).not.toHaveBeenCalled()
  })

  it('still hides a folder its own retained source owns', () => {
    const row = { ...folder('folder-0'), connectionId: 'source-0', executionHostId: null }
    const store = {
      getFolderWorkspace: () => row,
      getFolderWorkspaces: () => [row],
      getProjectGroup: () => undefined,
      getProjectGroups: () => [],
      getRepos: () => [],
      getSshTargets: () => [fencedTarget('source-0')]
    }

    expect(visibleFolderWorkspace(store, 'folder-0', () => userData)).toBeNull()
  })

  it('reads the group by id through the runtime catalog', () => {
    const row = folder('folder-0')
    const getProjectGroups = vi.fn(() => [])
    const store = {
      getFolderWorkspace: () => row,
      getFolderWorkspaces: () => [row],
      getProjectGroup: () => undefined,
      getProjectGroups,
      getRepos: () => [],
      getSshTargets: () => [fencedTarget('source-0')],
      getProjectHostSetups: () => []
    }

    expect(runtimeVisibleFolderWorkspace(store, 'folder-0')?.id).toBe('folder-0')
    expect(getProjectGroups).not.toHaveBeenCalled()
  })
})
