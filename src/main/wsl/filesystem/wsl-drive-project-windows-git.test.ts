import { describe, expect, it, vi } from 'vitest'
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  convertWslDriveProjectToWindowsGit,
  type WslDriveProjectDeps
} from './wsl-drive-project-windows-git'

const GLOBAL_WSL = { kind: 'wsl', distro: 'Ubuntu' } as const

function setup(
  options: {
    preference?: LocalWindowsRuntimePreference
    worktreeBasePath?: string
    links?: string[]
    gitMissing?: boolean
    wslAvailable?: boolean
    mappedIntoWsl?: boolean
  } = {}
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the conversion reads only these fields
  const project = {
    id: 'p1',
    displayName: 'app',
    sourceRepoIds: ['r1'],
    localWindowsRuntimePreference: options.preference
  } as Project
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the conversion reads only these fields
  const repo = {
    id: 'r1',
    path: 'C:\\src\\app',
    kind: 'git',
    worktreeBasePath: options.worktreeBasePath
  } as Repo
  const runWindowsGit = vi.fn(async (args: string[]) => {
    if (options.gitMissing) {
      throw new Error('ENOENT')
    }
    if (args[0] === 'rev-parse') {
      return '.git\n'
    }
    if (args.includes('--get')) {
      return args.includes('--local') ? '' : 'true\n'
    }
    return ''
  })
  // The already-on-Windows-Git pair view reads records through this hook, defaulting to the real reader.
  const deps: WslDriveProjectDeps & {
    readWorktreeRecords: () => Promise<{ entry: string; link: string }[]>
  } = {
    getProjects: () => [project],
    getRepos: () => [repo],
    resolveRuntime: (p) =>
      resolveProjectExecutionRuntime({
        appPlatform: 'win32',
        projectId: p.id,
        projectRuntimePreference: p.localWindowsRuntimePreference,
        globalWindowsRuntimeDefault: GLOBAL_WSL,
        wslAvailable: options.wslAvailable ?? true,
        availableWslDistros: ['Ubuntu']
      }),
    runWindowsGit,
    readWorktreeLinks: async () => options.links ?? [],
    readWorktreeRecords: async () => [],
    driveMapsIntoWsl: () => options.mappedIntoWsl === true
  }
  const writes = (): string[][] =>
    runWindowsGit.mock.calls.map(([args]) => args).filter((args) => !args.includes('--get'))
  return { deps, runWindowsGit, writes }
}

describe('converting a Windows-drive WSL project to Windows', () => {
  it.each([
    ['wsl-authored-worktrees', { links: ['/mnt/c/src/app-wt/.git'] }],
    ['worktree-folder-in-distro', { worktreeBasePath: '\\\\wsl.localhost\\Ubuntu\\home\\me' }],
    ['windows-git-missing', { gitMissing: true }],
    ['not-windows-drive', { mappedIntoWsl: true }]
  ])('a %s blocker stops it without writing to the repo', async (kind, options) => {
    // Still on WSL Git: a project already on Git for Windows lists its links by the drive-path conversion's pair plan.
    const preference = { kind: 'wsl', distro: 'Ubuntu' } as const
    const { deps, writes } = setup({ ...options, preference })
    const result = await convertWslDriveProjectToWindowsGit(deps, 'p1', {
      alignLineEndings: true,
      target: 'windows'
    })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.blockers.map((blocker) => blocker.kind)).toEqual([kind])
    expect(writes().filter((args) => args[0] === 'config')).toEqual([])
  })
})
