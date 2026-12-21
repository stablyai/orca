import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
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
  const expectedGitRoot = process.platform === 'win32' ? root.replace(/\\/g, '/') : root
  expect(await inspectFolderToGitConversion(root)).toEqual({
    conversion: {
      updates: { folderUpgradeGitRootPath: expectedGitRoot },
      rootSpellingMatches: true
    }
  })
})

it('rejects a nested folder inside a Git repository during folder-to-Git conversion', async () => {
  writeFileSync(join(root, 'gitconfig'), '[safe]\n\tdirectory = *\n')
  const nested = join(root, 'nested')
  mkdirSync(nested)
  expect(await inspectFolderToGitConversion(nested)).toEqual({ conversion: null })
})

it.skipIf(process.platform !== 'win32')(
  'converts a Windows folder when its saved path casing differs from Git output',
  async () => {
    writeFileSync(join(root, 'gitconfig'), '[safe]\n\tdirectory = *\n')
    const repoDir = join(root, 'MixedCaseRepo')
    mkdirSync(repoDir)
    execFileSync('git', ['init', '--quiet'], { cwd: repoDir })
    const mismatchedCasePath = repoDir
      .replace(/^[A-Z]:/, (drive) => drive.toLowerCase())
      .replace('MixedCaseRepo', 'mixedcaserepo')
    expect(mismatchedCasePath).not.toBe(repoDir)

    const result = await inspectFolderToGitConversion(mismatchedCasePath)
    expect(result.conversion).not.toBeNull()
    expect(result.conversion?.rootSpellingMatches).toBe(true)
    expect(
      normalizeRuntimePathForComparison(result.conversion!.updates.folderUpgradeGitRootPath!)
    ).toBe(normalizeRuntimePathForComparison(mismatchedCasePath))

    const nested = join(mismatchedCasePath, 'nested')
    mkdirSync(nested)
    expect(await inspectFolderToGitConversion(nested)).toEqual({ conversion: null })
  }
)
