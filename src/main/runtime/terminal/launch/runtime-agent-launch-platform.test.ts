import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveProjectExecutionRuntime } from '../../../../shared/execution-host/project-execution-runtime'
import {
  getWorkspaceRuntimePreference,
  normalizeProjectRuntimePreference
} from '../../../../shared/execution-host/project-runtime-preference'
import { getAgentLaunchPlatformForRepo } from './runtime-agent-launch-resolution'

const WSL_PATH = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\app'
const DRIVE_PATH = 'C:\\Users\\ada\\app'
const realPlatform = process.platform

type Case = {
  name: string
  path: string
  project?: unknown
  global?: unknown
  distros?: string[]
}

function runtimeFor(preference: unknown, global: unknown, distros: string[]) {
  return resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: 'p',
    projectRuntimePreference: preference,
    globalWindowsRuntimeDefault: global,
    wslAvailable: true,
    availableWslDistros: distros
  })
}

function reportedPlatform(c: Case): NodeJS.Platform {
  const repo: Pick<Repo, 'connectionId' | 'executionHostId' | 'path'> = {
    path: c.path,
    executionHostId: 'local',
    connectionId: null
  }
  return getAgentLaunchPlatformForRepo(
    repo,
    runtimeFor(c.project, c.global ?? { kind: 'windows-host' }, c.distros ?? ['Ubuntu'])
  )
}

/** The namespace desktop launch and History resume pick for the same workspace path. */
function desktopPlatform(c: Case): NodeJS.Platform {
  const runtime = runtimeFor(
    getWorkspaceRuntimePreference(
      c.project === undefined ? undefined : normalizeProjectRuntimePreference(c.project),
      c.path
    ),
    c.global ?? { kind: 'windows-host' },
    c.distros ?? ['Ubuntu']
  )
  const kind =
    runtime.status === 'resolved' ? runtime.runtime.kind : runtime.repair.preferredRuntime.kind
  return kind === 'wsl' ? 'linux' : 'win32'
}

const CASES: Case[] = [
  {
    name: 'WSL-share repo, no project runtime, global Windows',
    path: WSL_PATH
  },
  {
    name: 'WSL-share repo, no project runtime, global WSL to a missing distro',
    path: WSL_PATH,
    global: { kind: 'wsl', distro: 'Debian' },
    distros: ['Ubuntu']
  },
  {
    name: 'WSL-share repo, project pinned to Windows',
    path: WSL_PATH,
    project: { kind: 'windows-host' }
  },
  { name: 'drive repo, global Windows', path: DRIVE_PATH },
  {
    name: 'drive repo, global WSL',
    path: DRIVE_PATH,
    global: { kind: 'wsl', distro: 'Ubuntu' }
  },
  {
    name: 'drive repo, project WSL',
    path: DRIVE_PATH,
    project: { kind: 'wsl', distro: 'Ubuntu' }
  }
]

// worktree.ps and workspace rows send this as terminalPlatform; the phone maps win32 to the
// Windows namespace when it decides whether a history session can resume in the workspace.
describe('getAgentLaunchPlatformForRepo on a Windows host', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
  })

  it('reports linux for a WSL-share repo whose runtime comes from the Windows global default', () => {
    expect(reportedPlatform(CASES[0])).toBe('linux')
  })

  it('reports linux for a WSL-share repo outside any project', () => {
    expect(
      getAgentLaunchPlatformForRepo({
        path: WSL_PATH,
        executionHostId: 'local',
        connectionId: null
      })
    ).toBe('linux')
  })

  it('keeps a project pinned to the Windows host on win32', () => {
    expect(reportedPlatform(CASES[2])).toBe('win32')
  })

  it.each(CASES)('agrees with desktop launch and resume: $name', (c) => {
    expect(reportedPlatform(c)).toBe(desktopPlatform(c))
  })

  it('reports an SSH repo by its remote path family', () => {
    expect(
      getAgentLaunchPlatformForRepo({
        path: '/srv/app',
        executionHostId: null,
        connectionId: 'box'
      })
    ).toBe('linux')
  })
})
