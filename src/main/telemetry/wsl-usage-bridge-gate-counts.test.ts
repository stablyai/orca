import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  rememberWslMappedDriveAbsent,
  seedWslMappedDriveAnswers
} from '../wsl/filesystem/wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { telemetryEventSampleRate } from './event-sampling'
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

async function snapshotOf(store: WslUsageStore): Promise<object> {
  const userData = mkdtempSync(join(tmpdir(), 'orca-wsl-usage-'))
  try {
    return buildWslUsageSnapshot(await gatherWslUsageSnapshotInput(store, userData))
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}
const numbered = (path: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${path}${i}`)

// The bridge is deleted once these read 0, so a count that isn't sent must not look like one.
it('sends every bridge count under its own name, repos and folder workspaces alike', async () => {
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' }
  ])
  rememberWslMappedDriveAbsent('M', 1)
  const share = '\\\\wsl.localhost\\Ubuntu'
  const store = storeOf(
    ['C:\\app', 'Z:\\home\\me\\a', `${share}\\mnt\\c\\a`, 'M:\\a', ...numbered('Y:\\a', 20)],
    ['Z:\\home\\me\\b', `${share}\\mnt\\c\\b`, 'Y:\\b', ...numbered('M:\\b', 5)]
  )
  expect(await snapshotOf(store)).toMatchObject({
    bridge_projects: '2-5',
    bridge_projects_unknown_drive: '21+',
    bridge_projects_windows_drive: '2-5',
    bridge_projects_distro_worktrees: '1',
    bridge_projects_missing_drive: '6-20'
  })
})

// Sampled, the last users on the bridge could read as none, and it would be deleted under them.
it('always sends the snapshot of an install the bridge or WSL 1 still serves', async () => {
  const none = await snapshotOf(storeOf(['C:\\plain']))
  const rate = (props: object) =>
    telemetryEventSampleRate('wsl_usage_snapshot', { ...props }, 0, () => undefined)
  expect([none, {}].map(rate)).toEqual([0.1, 0.1])
  for (const key of [
    'bridge_projects',
    'bridge_projects_unknown_drive',
    'bridge_projects_missing_drive',
    'bridge_projects_windows_drive',
    'bridge_projects_distro_worktrees',
    'projects_wsl_windows_drive',
    'distros_wsl1'
  ]) {
    expect(rate({ ...none, [key]: '1' }), key).toBe(1)
  }
  for (const key of [
    'gh_from_default_distro',
    'glab_from_default_distro',
    'floating_folder_in_distro'
  ]) {
    expect(rate({ ...none, [key]: true }), key).toBe(1)
    expect(rate({ ...none, [key]: false }), key).toBe(0.1)
  }
})

it('sends the distros not proven free of a retired sign-in, and those with one, apart', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'orca-wsl-usage-'))
  const input = await gatherWslUsageSnapshotInput(storeOf([]), userData)
  rmSync(userData, { recursive: true, force: true })
  expect(
    buildWslUsageSnapshot({ ...input, unprovenCodexAuth: { unproven: 3, left: 1 } })
  ).toMatchObject({ codex_auth_drain_unproven: '2-5', codex_auth_drain_unproven_left: '1' })
})

it('sends a zero as a zero', async () => {
  expect(await snapshotOf(storeOf(['C:\\plain']))).toMatchObject({
    bridge_projects: '0',
    bridge_projects_unknown_drive: '0',
    bridge_projects_windows_drive: '0',
    bridge_projects_distro_worktrees: '0',
    bridge_projects_missing_drive: '0'
  })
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

// A share path deleted under a floating folder nobody counted would leave its terminals nowhere to start.
it('tells whether the floating folder is reached through a distro, and nothing when unsure', async () => {
  seedWslMappedDriveAnswers([
    { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' },
    { letter: 'Y', share: null, at: 1, lookup: 'read', absent: true }
  ])
  const answerFor = async (floatingTerminalCwd: string): Promise<unknown> => {
    const store = storeOf([])
    const settings = { ...store.getSettings(), floatingTerminalCwd }
    const snapshot = await snapshotOf({ ...store, getSettings: () => settings })
    return 'floating_folder_in_distro' in snapshot ? snapshot.floating_folder_in_distro : 'omitted'
  }
  expect(await answerFor('\\\\wsl.localhost\\Ubuntu\\home\\me')).toBe(true)
  expect(await answerFor('Z:\\home\\me')).toBe(true)
  expect(await answerFor('C:\\notes')).toBe(false)
  expect(await answerFor('~')).toBe(false)
  expect(await answerFor('Q:\\notes')).toBe('omitted')
  expect(await answerFor('Y:\\home')).toBe('omitted')
})
