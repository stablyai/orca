import { describe, expect, it } from 'vitest'
import type { SidebarHostOption } from '../../worktree-list/controls/sidebar-host-options'
import { defaultWslHostForAddProject } from './add-repo-default-wsl-host'

const local: SidebarHostOption = {
  id: 'local',
  label: 'This computer',
  detail: '',
  kind: 'local',
  health: 'local',
  presence: 'local'
}

function wslHost(overrides: Partial<SidebarHostOption> = {}): SidebarHostOption {
  return {
    id: 'runtime:wsl-ubuntu',
    label: 'Ubuntu',
    detail: '',
    kind: 'runtime',
    health: 'available',
    presence: 'configured',
    wslDistro: 'Ubuntu',
    ...overrides
  }
}

const wslDefault = { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'ubuntu' } } as const

describe('defaultWslHostForAddProject', () => {
  it('picks the default distro host regardless of name case', () => {
    const host = wslHost()
    expect(defaultWslHostForAddProject(wslDefault, [local, host], local, true)).toBe(host)
  })

  it('keeps Local when the default distro host is unavailable or stopped', () => {
    for (const health of ['disconnected', 'connecting', 'error'] as const) {
      const host = wslHost({ health })
      expect(defaultWslHostForAddProject(wslDefault, [local, host], local, true)).toBeUndefined()
    }
  })

  it('changes nothing off Windows', () => {
    expect(
      defaultWslHostForAddProject(wslDefault, [local, wslHost()], local, false)
    ).toBeUndefined()
  })

  it('changes nothing when another host is focused', () => {
    const remote = wslHost({ id: 'runtime:other', wslDistro: undefined })
    expect(
      defaultWslHostForAddProject(wslDefault, [local, wslHost(), remote], remote, true)
    ).toBeUndefined()
  })

  it('changes nothing when the Windows runtime default is the Windows host', () => {
    const settings = { localWindowsRuntimeDefault: { kind: 'windows-host' } } as const
    expect(defaultWslHostForAddProject(settings, [local, wslHost()], local, true)).toBeUndefined()
  })

  // `distro: null` is how a saved `{ kind: 'wsl' }` without a distro normalizes (WSL's own default).
  it('keeps Local when the WSL default names no distro', () => {
    const settings = { localWindowsRuntimeDefault: { kind: 'wsl', distro: null } } as const
    expect(defaultWslHostForAddProject(settings, [local, wslHost()], local, true)).toBeUndefined()
  })
})
