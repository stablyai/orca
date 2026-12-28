import { expect, it, vi } from 'vitest'
import { seedWslMappedDriveAnswers } from '../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  collectWslProjects,
  countProjectsOnUnknownDrives,
  type WslUsageStore
} from './wsl-usage-projects'

vi.mock('../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))

it('counts projects on a drive mapped into a distro as bridge projects, and names unknown drives', () => {
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' },
    { letter: 'D', share: null, at: 1, lookup: 'read' },
    { letter: 'F', share: null, at: 1, lookup: 'failed' },
    { letter: 'G', share: null, at: 1 },
    { letter: 'Y', share: '\\\\wsl.localhost\\Ubuntu', at: 1 }
  ])
  const paths = {
    mapped: 'Z:\\home\\me\\app',
    windowsFolderOfMapped: 'Z:\\mnt\\c\\app',
    local: 'D:\\app',
    failed: 'F:\\app',
    savedByOlderBuild: 'G:\\app',
    mappedByOlderBuild: 'Y:\\home\\me\\old',
    neverAsked: 'Q:\\app'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counts read only the catalog.
  const store = {
    getRepos: () => Object.entries(paths).map(([id, path]) => ({ id, path })),
    getProjects: () => [],
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getSettings: () => ({})
  } as unknown as WslUsageStore

  expect(collectWslProjects(store, false, () => new Map(), null)).toEqual([
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu', bridge: 'unmoved' },
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu' },
    { location: 'distro_fs', kind: 'git', distro: 'Ubuntu', bridge: 'unmoved' }
  ])
  expect(countProjectsOnUnknownDrives(store)).toBe(3)
})
