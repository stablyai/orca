// Both Windows Git conversion paths must fail closed when `.git/worktrees` cannot be read.
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { readWorktreeLinks } from '../../ipc/wsl/wsl-drive-worktree-links'

import { convertWslDriveProjectToWindowsGit } from './wsl-drive-project-windows-git'
import { startWslDriveUncConversion } from './wsl-drive-unc-conversion-run'

const fault = vi.hoisted((): { target: 'none' | 'folder' | 'record' } => ({ target: 'none' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const unreadable = () =>
    Promise.reject(Object.assign(new Error('records unreadable'), { code: 'EIO' }))
  return {
    ...actual,
    readdir: (...args: Parameters<typeof actual.readdir>) =>
      fault.target === 'none' || !/[\\/]\.git[\\/]worktrees$/.test(String(args[0]))
        ? actual.readdir(...args)
        : fault.target === 'folder'
          ? unreadable()
          : Promise.resolve(['wt']),
    readFile: (...args: Parameters<typeof actual.readFile>) =>
      fault.target === 'record' && String(args[0]).endsWith('gitdir')
        ? unreadable()
        : actual.readFile(...args)
  }
})

const DRIVE_REPO_PATH = 'C:\\work\\repo'
const UNC_REPO_PATH = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work\\repo'
const EXPECTED_ADMIN_ROOT = 'C:\\work\\repo\\.git\\worktrees'

let scratchDir = ''
let realGitDir = ''

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-wsl-drive-links-'))
  realGitDir = join(scratchDir, '.git')
  await mkdir(realGitDir, { recursive: true })
})

afterEach(async () => {
  fault.target = 'none'
  await removeTree(scratchDir)
})

function makeRepo(path: string): Repo {
  return {
    id: 'repo-1',
    path,
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 1,
    kind: 'git'
  }
}

function makeProject(): Project {
  return {
    id: 'proj-1',
    displayName: 'repo',
    badgeColor: '#000000',
    sourceRepoIds: ['repo-1'],
    createdAt: 1,
    updatedAt: 1
  }
}

async function fakeWindowsGit(args: string[]): Promise<string> {
  if (args[0] === '--version') {
    return 'git version 2.47.0.windows.1\n'
  }
  if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') {
    return '.git\n'
  }
  throw new Error('unset')
}

function readMappedWorktreeLinks(commonDir: string): Promise<string[]> {
  return readWorktreeLinks(
    scratchDir,
    commonDir === 'C:\\work\\repo\\.git' ? realGitDir : commonDir
  )
}

const expectedBlocker = {
  kind: 'worktree-links-unreadable' as const,
  repoId: 'repo-1',
  path: EXPECTED_ADMIN_ROOT
}

function convertDriveProject() {
  return convertWslDriveProjectToWindowsGit(
    {
      getProjects: () => [makeProject()],
      getRepos: () => [makeRepo(DRIVE_REPO_PATH)],
      resolveRuntime: () => ({
        status: 'resolved',
        runtime: {
          kind: 'wsl',
          hostPlatform: 'wsl',
          projectId: 'proj-1',
          distro: 'Ubuntu',
          reason: 'global-default',
          cacheKey: 'wsl:Ubuntu'
        }
      }),
      runWindowsGit: fakeWindowsGit,
      readWorktreeLinks: readMappedWorktreeLinks
    },
    'proj-1',
    { alignLineEndings: false }
  )
}

function convertUncProject() {
  const baseState = getDefaultPersistedState(scratchDir)
  return startWslDriveUncConversion(
    {
      userDataPath: scratchDir,
      profileId: 'default',
      readDriveMounts: async () => [{ mountPoint: '/mnt/c', windowsRoot: 'C:\\' }],
      readProfileState: async () => ({
        ...baseState,
        repos: [makeRepo(UNC_REPO_PATH)],
        projects: [makeProject()]
      }),
      pause: async () => {
        throw new Error('pause must not run when worktree links are unreadable')
      },
      restart: () => {
        throw new Error('restart must not run when worktree links are unreadable')
      },
      newMigrationId: () => 'mig-1',
      now: () => new Date('2026-12-01T00:00:00Z'),
      runWindowsGit: fakeWindowsGit
    },
    { distro: 'Ubuntu', repoIds: ['repo-1'] }
  )
}

describe('Windows Git conversion worktree-link guard', () => {
  it('converts a drive project whose repository has no worktrees folder', async () => {
    await expect(convertDriveProject()).resolves.toEqual({
      ok: true,
      preference: { kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' },
      alignedLineEndingRepoIds: []
    })
  })

  it.each(['folder', 'record'] as const)(
    'refuses a drive project with an unreadable %s',
    async (target) => {
      fault.target = target
      await expect(convertDriveProject()).resolves.toEqual({
        ok: false,
        blockers: [expectedBlocker]
      })
    }
  )

  it('refuses a drive project whose .git folder is gone', async () => {
    await removeTree(realGitDir)
    await expect(convertDriveProject()).resolves.toEqual({
      ok: false,
      blockers: [expectedBlocker]
    })
  })

  it.each(['folder', 'record'] as const)(
    'refuses a UNC project with an unreadable %s',
    async (target) => {
      fault.target = target
      await expect(convertUncProject()).resolves.toEqual({
        outcome: 'refused',
        blockers: [expectedBlocker]
      })
    }
  )
})
