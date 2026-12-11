// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Project } from '../../../../../../shared/project/project-types'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { AgentRuntimeSetting } from '../../agents/runtime/AgentRuntimeSetting'
import { ProjectWindowsRuntimeSetting } from '../../repository/runtime/ProjectWindowsRuntimeSetting'
import { DefaultWindowsProjectRuntimeSetting } from './DefaultWindowsProjectRuntimeSetting'

const HINT = 'To run agents in WSL, add the project on its WSL host instead.'
const LEAVE_PROJECT =
  "WSL can't be selected again; you can add the project on its WSL host instead."
const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const WINDOWS = { kind: 'windows-host' } as const
type RuntimeDefault = GlobalSettings['localWindowsRuntimeDefault']

/** WSL hosts on and taking new work: the only state that retires the WSL runtime. */
function hostsTakeNewWork(on: boolean): void {
  vi.stubGlobal('api', { runtimeEnvironments: { wslHosts: {} } })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp/fixture-home'), experimentalWslHosts: on },
    wslHostsAcceptNewWork: on,
    wslHostServerFiles: 'present'
  })
}

beforeEach(() => hostsTakeNewWork(true))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function radios(): string[] {
  return screen.getAllByRole('radio').map((radio) => radio.textContent ?? '')
}

function renderProject(
  preference: Project['localWindowsRuntimePreference'],
  def: RuntimeDefault,
  updateProject = vi.fn()
) {
  render(
    <ProjectWindowsRuntimeSetting
      project={{
        id: 'p',
        displayName: 'app',
        badgeColor: '#000',
        kind: 'git',
        sourceRepoIds: ['r'],
        createdAt: 0,
        updatedAt: 0,
        localWindowsRuntimePreference: preference
      }}
      settings={{ localWindowsRuntimeDefault: def }}
      isLocalWindowsProject
      wslAvailable
      wslDistros={['Ubuntu']}
      wslCapabilitiesLoading={false}
      updateProject={updateProject}
    />
  )
  return updateProject
}

const capabilities = {
  wslSupportedPlatform: true,
  wslAvailable: true,
  wslDistros: ['Ubuntu'],
  wslCapabilitiesLoading: false
}

describe('project runtime setting', () => {
  it('offers no WSL choice for a Windows project, and points to the WSL host instead', () => {
    renderProject(undefined, WINDOWS)
    expect(radios()).toEqual(['Default (Windows)', 'Windows'])
    expect(screen.getByText(HINT)).toBeTruthy()
  })

  it('keeps showing an existing WSL project with its distro', () => {
    renderProject({ kind: 'wsl', distro: 'Ubuntu' }, WINDOWS)
    expect(radios()).toEqual(['Default (Windows)', 'Windows', 'WSL'])
    expect(screen.getByRole('radio', { name: 'WSL' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('combobox').textContent).toContain('Ubuntu')
    expect(screen.queryByText(HINT)).toBeNull()
  })

  it('keeps a project inheriting a legacy WSL default, but a Windows project cannot go back to it', () => {
    renderProject(undefined, UBUNTU)
    expect(radios()).toEqual([expect.stringContaining('Default'), 'Windows'])
    cleanup()
    renderProject({ kind: 'windows-host' }, UBUNTU)
    expect(radios()).toEqual(['Windows'])
  })

  it('confirms before a WSL project leaves WSL for good', () => {
    const updateProject = renderProject({ kind: 'wsl', distro: 'Ubuntu' }, WINDOWS)
    fireEvent.click(screen.getByRole('radio', { name: 'Windows' }))
    expect(updateProject).not.toHaveBeenCalled()
    expect(screen.getByText(LEAVE_PROJECT)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Apply runtime change' }))
    expect(updateProject).toHaveBeenCalledWith('p', {
      localWindowsRuntimePreference: { kind: 'windows-host' }
    })
  })

  it('with WSL hosts off, keeps every choice and switches without a confirm', () => {
    hostsTakeNewWork(false)
    const updateProject = renderProject({ kind: 'wsl', distro: 'Ubuntu' }, WINDOWS)
    fireEvent.click(screen.getByRole('radio', { name: 'Windows' }))
    expect(updateProject).toHaveBeenCalled()
    cleanup()
    renderProject(undefined, WINDOWS)
    expect(radios()).toEqual(['Default (Windows)', 'Windows', 'WSL'])
    expect(screen.queryByText(HINT)).toBeNull()
  })
})

describe('global default runtime settings', () => {
  it('offers no WSL default on a Windows default', () => {
    render(
      <DefaultWindowsProjectRuntimeSetting
        settings={{ localWindowsRuntimeDefault: WINDOWS }}
        updateSettings={vi.fn()}
        {...capabilities}
      />
    )
    render(
      <AgentRuntimeSetting
        settings={{ localWindowsRuntimeDefault: WINDOWS }}
        updateSettings={vi.fn()}
        refresh={vi.fn()}
        {...capabilities}
      />
    )
    expect(radios()).toHaveLength(2)
    expect(screen.queryByRole('radio', { name: 'WSL' })).toBeNull()
    expect(screen.getAllByText(new RegExp(HINT.replace(/\./g, '\\.')))).toHaveLength(2)
  })

  it('with WSL hosts off, still offers WSL as the default', () => {
    hostsTakeNewWork(false)
    render(
      <DefaultWindowsProjectRuntimeSetting
        settings={{ localWindowsRuntimeDefault: WINDOWS }}
        updateSettings={vi.fn()}
        {...capabilities}
      />
    )
    expect(screen.getByRole('radio', { name: 'WSL' })).toBeTruthy()
  })

  it('keeps showing a saved WSL default and confirms before leaving it, naming inheriting projects', () => {
    const updateSettings = vi.fn()
    render(
      <DefaultWindowsProjectRuntimeSetting
        settings={{ localWindowsRuntimeDefault: UBUNTU }}
        updateSettings={updateSettings}
        {...capabilities}
      />
    )
    expect(screen.getByRole('radio', { name: 'WSL' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('combobox').textContent).toContain('Ubuntu')
    fireEvent.click(screen.getByRole('radio', { name: 'Windows' }))
    expect(updateSettings).not.toHaveBeenCalled()
    expect(screen.getByText(/Projects that use the default also leave WSL/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Apply runtime change' }))
    expect(updateSettings).toHaveBeenCalledWith({ localWindowsRuntimeDefault: WINDOWS })
  })

  it('the agent runtime default confirms before leaving WSL too', () => {
    const updateSettings = vi.fn()
    render(
      <AgentRuntimeSetting
        settings={{ localWindowsRuntimeDefault: UBUNTU }}
        updateSettings={updateSettings}
        refresh={vi.fn()}
        {...capabilities}
      />
    )
    fireEvent.click(screen.getByRole('radio', { name: 'This device' }))
    expect(updateSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Apply runtime change' }))
    expect(updateSettings).toHaveBeenCalledWith({ localWindowsRuntimeDefault: WINDOWS })
  })
})
