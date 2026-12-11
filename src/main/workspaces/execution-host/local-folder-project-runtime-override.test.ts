import { afterEach, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Project } from '../../../shared/project/project-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  resolveLocalProjectRuntimeForWorktreeId,
  resolveLocalWorkspaceRuntime
} from './local-project-runtime-resolution'

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

const folderRepo: Repo = {
  id: 'repo-downloads',
  path: 'C:\\Users\\me\\Downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder'
}

const project: Project = {
  id: 'project-downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  kind: 'folder',
  sourceRepoIds: [folderRepo.id],
  localWindowsRuntimePreference: { kind: 'windows-host' },
  createdAt: 0,
  updatedAt: 0
}

const store = {
  getSettings: () => ({ localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' } }),
  getProjects: () => [project],
  getRepo: (id: string) => (id === folderRepo.id ? folderRepo : undefined)
}

// The per-project Settings control for a C:\ folder only helps if main honors what it writes.
it('runs a Windows-drive folder project pinned to Windows on Windows despite a WSL default', () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const expected = { status: 'resolved', runtime: { kind: 'windows-host' } }
  expect(
    resolveLocalProjectRuntimeForWorktreeId(
      store,
      composeWorktreeId(folderRepo.id, folderRepo.path)
    )
  ).toMatchObject(expected)
  expect(resolveLocalWorkspaceRuntime(store, folderRepo, folderRepo.path)).toMatchObject(expected)
})
