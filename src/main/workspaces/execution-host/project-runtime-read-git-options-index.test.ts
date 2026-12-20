// The username sweep's per-sweep index: only local Git repos whose reads run in a distro are keyed.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { indexProjectRuntimeReadGitOptions } from './project-runtime-git-options'

const platform = process.platform
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `C:\\src\\${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git',
  ...extra
})

const project = (id: string, sourceRepoIds: string[]): Project => ({
  id,
  displayName: id,
  badgeColor: 'blue',
  sourceRepoIds,
  createdAt: 0,
  updatedAt: 0,
  localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' }
})

it('keys only local, non-folder, non-legacy repos with a resolved WSL runtime', () => {
  const local = repo('a')
  const twin = repo('a', { executionHostId: 'runtime:env1' })
  const excluded = [repo('folder', { kind: 'folder' }), repo('legacy'), repo('orphan')]
  const repos = [local, twin, ...excluded]
  const index = indexProjectRuntimeReadGitOptions(
    {
      getProjects: () => [project('p-a', ['a']), project('p-rest', ['folder', 'legacy'])],
      getSettings: () => ({
        experimentalWslHosts: true,
        localWindowsRuntimeDefault: { kind: 'windows-host' },
        wslDriveLegacyGitRepoIds: ['legacy']
      })
    },
    repos
  )

  expect(index?.get(local)).toEqual({ wslDistro: 'Ubuntu' })
  expect(index?.get(twin)).toBeUndefined()
  expect(excluded.map((row) => index?.get(row))).toEqual([undefined, undefined, undefined])
})
