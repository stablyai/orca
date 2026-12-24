import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  inspectFolderToGitConversion,
  proveRepoKindChange
} from '../../../workspaces/catalog/folder-repo-git-conversion'
import { inspectGitRepoAccessAsync, inspectGitRepoForRegistrationAsync } from './repo-detection'
import {
  localGitRuntimeDistro,
  setLocalGitRuntimeRouter
} from '../../command-runner/host-routing/local-git-runtime-route'
import type * as LocalGitRuntimeRoute from '../../command-runner/host-routing/local-git-runtime-route'

// The router only routes Windows drive paths on win32; the test's temp repo is neither.
vi.mock('../../command-runner/host-routing/local-git-runtime-route', async (importActual) => {
  const actual = await importActual<typeof LocalGitRuntimeRoute>()
  return { ...actual, localGitRuntimeDistro: vi.fn(actual.localGitRuntimeDistro) }
})

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-dubious-ownership-'))
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  // Real Git reports dubious ownership without a second OS user.
  vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  // A host-level `safe.directory = *` would otherwise trust the repo.
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

afterEach(() => {
  setLocalGitRuntimeRouter(null)
  vi.mocked(localGitRuntimeDistro).mockReset()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('reports Git ownership refusals instead of accepting the .git marker', async () => {
  expect(await inspectGitRepoForRegistrationAsync(root)).toEqual({
    isRepo: false,
    ownershipError: expect.stringMatching(
      /^Git detected dubious ownership in repository at [\s\S]*\n\tgit config --global --add safe\.directory \S/
    ),
    rootPath: root,
    mainRepoPath: null
  })
  expect((await inspectGitRepoAccessAsync(root)).isRepo).toBe(false)
  const folderProject = {
    id: 'r1',
    path: root,
    displayName: 'r1',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder' as const
  }
  await expect(proveRepoKindChange(folderProject, 'git')).rejects.toThrow(/safe\.directory/)
})

it('converts a refused folder once the user trusts it, with the .git marker unchanged', async () => {
  expect(await inspectFolderToGitConversion(root)).toEqual({
    conversion: null,
    ownershipError: expect.stringContaining('safe.directory')
  })
  writeFileSync(join(root, 'gitconfig'), '[safe]\n\tdirectory = *\n')
  expect((await inspectFolderToGitConversion(root)).conversion).not.toBeNull()
})

it('keeps the ownership refusal when the WSL-hosts router sends the folder to host Git', async () => {
  setLocalGitRuntimeRouter(() => undefined)
  expect(await inspectGitRepoForRegistrationAsync(root)).toMatchObject({
    isRepo: false,
    ownershipError: expect.stringContaining('git config --global --add safe.directory')
  })
  expect(localGitRuntimeDistro).toHaveBeenCalledWith(root)
})

it('keeps the .git marker fallback when the folder Git runs in WSL', async () => {
  // Host Git's ownership check doesn't bind the distro's Git that will actually run here.
  vi.mocked(localGitRuntimeDistro).mockReturnValue('Ubuntu')
  expect(await inspectGitRepoForRegistrationAsync(root)).toMatchObject({
    isRepo: true,
    ownershipError: undefined
  })
  expect(await inspectFolderToGitConversion(root)).toEqual({
    conversion: { updates: { folderUpgradeGitRootPath: root }, rootSpellingMatches: true }
  })
})

it('registers the long name when Git fails on a Windows 8.3 short path', async () => {
  vi.mocked(localGitRuntimeDistro).mockReturnValue('Ubuntu')
  // A symlink stands in for the short name; both resolve through realpath.
  const shortPath = join(mkdtempSync(join(tmpdir(), 'orca-short-name-')), 'ORCA~1')
  symlinkSync(root, shortPath, 'junction')
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  try {
    expect(await inspectGitRepoForRegistrationAsync(shortPath)).toMatchObject({
      isRepo: true,
      rootPath: realpathSync(root)
    })
  } finally {
    Object.defineProperty(process, 'platform', platform)
    rmSync(dirname(shortPath), { recursive: true, force: true })
  }
})
