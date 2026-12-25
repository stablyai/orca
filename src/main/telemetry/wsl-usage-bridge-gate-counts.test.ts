import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  rememberWslMappedDriveAbsent,
  seedWslMappedDriveAnswers
} from '../wsl/filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import type { WslUsageStore } from './wsl-usage-projects'
import {
  countWindowsDriveReposWithWslWorktrees,
  gatherWslUsageSnapshotInput
} from './wsl-usage-reporter'
import { buildWslUsageSnapshot } from './wsl-usage-snapshot'

const { readLinks } = vi.hoisted(() => ({ readLinks: vi.fn() }))
vi.mock('../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => false
}))

beforeEach(() => lastKnownWslMappedDrives.clear())
afterEach(() => vi.restoreAllMocks())
vi.mock('../git/worktrees/removal/worktree-prune-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWorktreeLinks: readLinks
}))

const storeOf = (repos: string[], folders: string[] = [], wslRuntime = false): WslUsageStore =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the counts read only the catalog.
  ({
    getRepos: () => repos.map((path) => ({ id: path, path })),
    getProjects: () => [],
    getFolderWorkspaces: () => folders.map((folderPath) => ({ id: folderPath, folderPath })),
    getProjectGroups: () => [],
    getAllWorktreeMeta: () => ({ 'C:\\app::\\\\wsl.localhost\\Ubuntu\\home\\me\\tree': {} }),
    getHostRepoCatalogSnapshots: () => [],
    getSettings: () => ({
      workspaceDir: 'C:\\orca',
      ...(wslRuntime ? { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' } } : {})
    })
  }) as unknown as WslUsageStore

// The bridge is deleted once these read 0, so a count that isn't sent must not look like one.
it('sends every bridge count, repos and folder workspaces alike', async () => {
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' }
  ])
  rememberWslMappedDriveAbsent('M', 1)
  const share = '\\\\wsl.localhost\\Ubuntu'
  const store = storeOf(
    ['C:\\app', 'Z:\\home\\me\\a', 'Y:\\a', `${share}\\mnt\\c\\a`, 'M:\\a'],
    ['Z:\\home\\me\\b', 'Y:\\b', `${share}\\mnt\\c\\b`, 'M:\\b']
  )
  const userData = mkdtempSync(join(tmpdir(), 'orca-wsl-usage-'))
  try {
    const snapshot = buildWslUsageSnapshot(await gatherWslUsageSnapshotInput(store, userData))
    expect(snapshot).toMatchObject({
      bridge_projects: '2-5',
      bridge_projects_unknown_drive: '2-5',
      bridge_projects_windows_drive: '2-5',
      bridge_projects_distro_worktrees: '1',
      bridge_projects_missing_drive: '2-5'
    })
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})

it('never reads worktree links on a drive that may lead into a stopped distro', async () => {
  seedWslMappedDriveAnswers([
    { letter: 'D', share: null, at: 1, lookup: 'read' },
    { letter: 'G', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'failed' }
  ])
  readLinks.mockReset().mockResolvedValue([])
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  await countWindowsDriveReposWithWslWorktrees(storeOf(['D:\\app', 'G:\\app', 'Q:\\app'], [], true))
  expect(readLinks.mock.calls.map(([path]) => String(path).slice(0, 2))).toEqual(['D:'])
})
