import type { ProjectUpdateArgs } from '../../../../shared/project/project-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { describe, expect, it, vi } from 'vitest'
import {
  saveWindowsRuntime,
  switchGlobalDefaultToWindows,
  type AskWriteDeps
} from './wsl-drive-runtime-ask-writes'

type ProjectUpdates = ProjectUpdateArgs['updates']

function deps(overrides: Partial<AskWriteDeps> = {}) {
  const calls: string[] = []
  const base: AskWriteDeps = {
    projects: [
      {
        id: 'a',
        displayName: 'a',
        sourceRepoIds: ['ra'],
        localWindowsRuntimePreference: undefined
      },
      { id: 'b', displayName: 'b', sourceRepoIds: ['rb'], localWindowsRuntimePreference: undefined }
    ],
    repos: [
      { id: 'ra', path: 'C:\\src\\a', connectionId: null },
      { id: 'rb', path: 'C:\\src\\b', connectionId: null }
    ],
    worktreePathsByRepo: {},
    settings: {
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' },
      localAccountRuntime: 'auto',
      wslDriveLegacyGitRepoIds: ['ra', 'other']
    },
    updateProject: vi.fn(
      async (projectId: string, updates: Partial<GlobalSettings> | ProjectUpdates) => {
        calls.push(`project:${projectId}:${JSON.stringify(updates)}`)
        return true
      }
    ),
    updateSettingsOrThrow: vi.fn(async (updates: Partial<GlobalSettings> | ProjectUpdates) => {
      calls.push(`settings:${JSON.stringify(updates)}`)
    }),
    warn: vi.fn(),
    ...overrides
  }
  return { deps: base, calls }
}

describe('switchGlobalDefaultToWindows', () => {
  it('pins every inheriting project before one save flips the default and holds the account target', async () => {
    const { deps: d, calls } = deps()
    expect(await switchGlobalDefaultToWindows(d, [])).toBe(true)
    expect(calls).toEqual([
      'project:a:{"localWindowsRuntimePreference":{"kind":"wsl","distro":"Ubuntu"}}',
      'project:b:{"localWindowsRuntimePreference":{"kind":"wsl","distro":"Ubuntu"}}',
      'settings:{"localAccountRuntime":"wsl","localAccountWslDistro":"Ubuntu","wslDriveRuntimeAsk":{"accountHold":{"distro":"Ubuntu","previousWslDistro":null}},"localWindowsRuntimeDefault":{"kind":"windows-host"}}'
    ])
  })

  it('stops at a failed pin and never flips the default', async () => {
    const { deps: d, calls } = deps({
      updateProject: vi.fn(async (projectId: string) => {
        calls.push(`project:${projectId}`)
        return false
      })
    })
    expect(await switchGlobalDefaultToWindows(d, [])).toBe(false)
    expect(calls).toEqual(['project:a'])
    expect(d.updateSettingsOrThrow).not.toHaveBeenCalled()
  })
})

describe('switchGlobalDefaultToWindows with a conflict', () => {
  const card = { displayName: 'b', distro: 'Ubuntu', cloneUrl: null, hasWslFolder: false }
  const askable = [{ ...card, projectId: 'b', otherDistro: 'Debian' }]
  const conflict = { worktreePathsByRepo: { rb: ['\\\\wsl.localhost\\Debian\\home\\me\\wt'] } }

  it('refuses while the conflict card is unanswered', async () => {
    const { deps: d } = deps(conflict)
    expect(await switchGlobalDefaultToWindows(d, askable)).toBe(false)
    expect(d.updateProject).not.toHaveBeenCalled()
  })

  it('pins an answered conflict to its distro like the rest, then flips the default', async () => {
    const { deps: base, calls } = deps(conflict)
    const settings = { ...base.settings, wslDriveRuntimeAsk: { answeredProjectIds: ['b'] } }
    expect(await switchGlobalDefaultToWindows({ ...base, settings }, askable)).toBe(true)
    expect(calls).toContain(
      'project:b:{"localWindowsRuntimePreference":{"kind":"wsl","distro":"Ubuntu"}}'
    )
    expect(calls.at(-1)).toContain('"localWindowsRuntimeDefault":{"kind":"windows-host"}')
  })
})

describe('saveWindowsRuntime', () => {
  it('saves Windows explicitly, then drops only this project from the legacy Git split', async () => {
    const { deps: d, calls } = deps()
    expect(await saveWindowsRuntime(d, 'a')).toBe(true)
    expect(calls).toEqual([
      'project:a:{"localWindowsRuntimePreference":{"kind":"windows-host"}}',
      'settings:{"wslDriveLegacyGitRepoIds":["other"]}'
    ])
  })

  it('releases a held account target with the cleanup once no project runs in WSL', async () => {
    const { deps: d, calls } = deps()
    d.projects = [
      { ...d.projects[0]!, localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' } }
    ]
    d.settings = {
      localWindowsRuntimeDefault: { kind: 'windows-host' },
      localAccountRuntime: 'wsl',
      localAccountWslDistro: 'Ubuntu',
      wslDriveLegacyGitRepoIds: [],
      wslDriveRuntimeAsk: { accountHold: { distro: 'Ubuntu', previousWslDistro: null } }
    }
    expect(await saveWindowsRuntime(d, 'a')).toBe(true)
    expect(calls[1]).toBe(
      'settings:{"wslDriveRuntimeAsk":{},"localAccountRuntime":"auto","localAccountWslDistro":null}'
    )
  })

  it('reports a failed legacy cleanup without undoing the saved runtime', async () => {
    const { deps: d } = deps({
      updateSettingsOrThrow: vi.fn(async () => {
        throw new Error('disk full')
      })
    })
    expect(await saveWindowsRuntime(d, 'a')).toBe(true)
    expect(d.warn).toHaveBeenCalledTimes(1)
  })

  it('writes nothing more when the runtime save fails', async () => {
    const { deps: d } = deps({ updateProject: vi.fn(async () => false) })
    expect(await saveWindowsRuntime(d, 'a')).toBe(false)
    expect(d.updateSettingsOrThrow).not.toHaveBeenCalled()
  })
})
