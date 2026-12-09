// @vitest-environment happy-dom

import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Project } from '../../../../../shared/project/project-types'
import { ProjectWindowsRuntimeSetting } from '../repository/runtime/ProjectWindowsRuntimeSetting'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsNavigationModel } from '../navigation/use-settings-navigation-model'
import { useSettingsTerminalModel } from './use-settings-terminal-model'

const caps = (hostPlatform: NodeJS.Platform | null, wslDistros: string[]) => ({
  hostPlatform,
  wslAvailable: wslDistros.length > 0,
  wslDistros,
  isLoading: false
})
vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The Settings scope is a WSL host: a Linux machine with no WSL of its own.
  useWindowsTerminalCapabilities: () => caps('linux', []),
  // The desktop only reports its distros when Settings asks it to load them.
  useLocalWindowsTerminalCapabilities: (enabled: boolean) =>
    enabled ? caps('win32', ['Ubuntu']) : caps(null, [])
}))
vi.mock('@/runtime/hosts/capabilities/useWindowsTerminalCapabilityOwnerKey', () => ({
  useWindowsTerminalCapabilityOwnerKey: () => 'wsl-ubuntu'
}))

afterEach(cleanup)

it('gives a local project the desktop WSL distros while Settings is scoped to a WSL host', () => {
  const model = {
    settingsHostScope: {
      target: { kind: 'environment', environmentId: 'wsl-ubuntu' },
      available: true
    },
    isWindows: true,
    isWebClient: false,
    settingsProjectList: [],
    settingsProjectHostSelection: {},
    settingsProjectSetupSelection: {},
    repos: [],
    mountedSectionIds: new Set(['repo-downloads']),
    setMountedSectionIds: () => {}
  }
  const navigation = { neededSectionIds: new Set(['repo-downloads']) }
  const { result } = renderHook(() =>
    useSettingsTerminalModel(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the fields set above.
      model as unknown as SettingsStoreModel,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only neededSectionIds.
      navigation as unknown as SettingsNavigationModel
    )
  )
  const desktop = result.current.localWindowsRuntimeCapabilities
  expect(desktop.wslDistros).toEqual(['Ubuntu'])

  const project: Project = {
    id: 'project-downloads',
    displayName: 'Downloads',
    badgeColor: '#000',
    kind: 'folder',
    sourceRepoIds: ['repo-downloads'],
    createdAt: 0,
    updatedAt: 0
  }
  render(
    <ProjectWindowsRuntimeSetting
      project={project}
      settings={getDefaultSettings('/tmp/fixture-home')}
      isLocalWindowsProject={result.current.localWslSupportedPlatform}
      wslAvailable={desktop.wslAvailable}
      wslDistros={desktop.wslDistros}
      wslCapabilitiesLoading={desktop.isLoading}
      updateProject={() => {}}
    />
  )
  expect(screen.getByRole('radio', { name: 'WSL' }).getAttribute('aria-disabled')).not.toBe('true')
})
