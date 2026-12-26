import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { proveRepoKindChange } from '../../../workspaces/catalog/folder-repo-git-conversion'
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
