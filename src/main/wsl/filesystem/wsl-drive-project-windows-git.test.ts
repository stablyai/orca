import { describe, expect, it, vi } from 'vitest'
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  alignWslDriveProjectLineEndings,
  convertWslDriveProjectToWindowsGit,
  previewWslDriveProjectWindowsGit,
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
  const deps: WslDriveProjectDeps = {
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
    driveMapsIntoWsl: () => options.mappedIntoWsl === true
  }
  const writes = (): string[][] =>
    runWindowsGit.mock.calls.map(([args]) => args).filter((args) => !args.includes('--get'))
  return { deps, runWindowsGit, writes }
}

describe('converting a Windows-drive WSL project to Windows', () => {
  it('saves an explicit Windows runtime that a global WSL default cannot pull back', async () => {
    const { deps } = setup()
    const result = await convertWslDriveProjectToWindowsGit(deps, 'p1', {
      alignLineEndings: false,
      target: 'windows'
    })
    expect(result).toEqual({
      ok: true,
      preference: { kind: 'windows-host' },
      alignedLineEndingRepoIds: []
    })
    const preference = result.ok ? result.preference : undefined
    const resolved = resolveProjectExecutionRuntime({
      appPlatform: 'win32',
      projectId: 'p1',
      projectRuntimePreference: preference,
      globalWindowsRuntimeDefault: GLOBAL_WSL
    })
    expect(resolved.status === 'resolved' && resolved.runtime.kind).toBe('windows-host')
  })

  it('converts a project already on Windows Git, which the WSL Git route refuses', async () => {
    const preference = { kind: 'wsl', distro: 'Ubuntu', git: 'windows-host' } as const
    expect(
      (await previewWslDriveProjectWindowsGit(setup({ preference }).deps, 'p1')).blockers
    ).toEqual([{ kind: 'not-wsl-runtime' }])
    const result = await convertWslDriveProjectToWindowsGit(setup({ preference }).deps, 'p1', {
      alignLineEndings: false,
      target: 'windows'
    })
    expect(result.ok && result.preference).toEqual({ kind: 'windows-host' })
  })

  it('leaves WSL without a working distro, which the WSL Git route must repair first', async () => {
    const options = { wslAvailable: false }
    expect((await previewWslDriveProjectWindowsGit(setup(options).deps, 'p1')).blockers).toEqual([
      { kind: 'runtime-needs-repair' }
    ])
    const result = await convertWslDriveProjectToWindowsGit(setup(options).deps, 'p1', {
      alignLineEndings: false,
      target: 'windows'
    })
    expect(result.ok).toBe(true)
  })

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

  it('writes no line endings itself; they follow only once the runtime is saved', async () => {
    const { deps, writes } = setup()
    const result = await convertWslDriveProjectToWindowsGit(deps, 'p1', {
      alignLineEndings: true,
      target: 'windows'
    })
    expect(result.ok).toBe(true)
    expect(writes().filter((args) => args[0] === 'config')).toEqual([])
    expect(await alignWslDriveProjectLineEndings(deps, 'p1')).toEqual(['r1'])
    expect(writes().filter((args) => args[0] === 'config')).toEqual([
      ['config', '--local', 'core.autocrlf', 'true']
    ])
  })

  it("converts past another host's repo, which the Windows runtime leaves alone, but not past a WSL folder", async () => {
    const { deps } = setup()
    const sshRepo = { id: 'r2', path: '/srv/app', kind: 'git' as const, connectionId: 'ssh-1' }
    const uncRepo = {
      id: 'r3',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
      kind: 'git' as const
    }
    const withRepo = (extra: Partial<Repo>): WslDriveProjectDeps => ({
      ...deps,
      getProjects: () =>
        deps.getProjects().map((p) => ({ ...p, sourceRepoIds: ['r1', 'r2', 'r3'] })),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the conversion reads only these fields
      getRepos: () => [...deps.getRepos(), extra as Repo]
    })
    const windows = { alignLineEndings: false, target: 'windows' } as const
    expect((await convertWslDriveProjectToWindowsGit(withRepo(sshRepo), 'p1', windows)).ok).toBe(
      true
    )
    const blocked = await convertWslDriveProjectToWindowsGit(withRepo(uncRepo), 'p1', windows)
    expect(!blocked.ok && blocked.blockers).toEqual([{ kind: 'not-windows-drive', repoId: 'r3' }])
  })

  it('is idempotent: a project already on Windows converts again with no writes', async () => {
    const { deps, writes } = setup({ preference: { kind: 'windows-host' } })
    const result = await convertWslDriveProjectToWindowsGit(deps, 'p1', {
      alignLineEndings: true,
      target: 'windows'
    })
    expect(result).toEqual({
      ok: true,
      preference: { kind: 'windows-host' },
      alignedLineEndingRepoIds: []
    })
    expect(writes()).toEqual([])
  })
})
