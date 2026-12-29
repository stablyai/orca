// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { useSettingsTerminalModel } from './use-settings-terminal-model'

const navigation = { neededSectionIds: new Set<string>() }

function openSettings(shell: string) {
  return renderHook(
    ({ terminalWindowsShell }) =>
      useSettingsTerminalModel(
        {
          settings: { ...getDefaultSettings('/home/u'), terminalWindowsShell },
          settingsHostScope: LOCAL_SETTINGS_HOST_SCOPE,
          isWindows: false,
          isWebClient: false,
          settingsProjectList: [],
          settingsProjectHostSelection: {},
          settingsProjectSetupSelection: {},
          repos: [],
          mountedSectionIds: new Set(),
          setMountedSectionIds: () => {}
        },
        navigation
      ).offersWslDefaultShell,
    { initialProps: { terminalWindowsShell: shell } }
  )
}

it('keeps offering WSL after another default shell is picked, until Settings closes', () => {
  const settings = openSettings('wsl.exe')
  settings.rerender({ terminalWindowsShell: 'powershell.exe' })
  expect(settings.result.current).toBe(true)
  settings.unmount()

  expect(openSettings('powershell.exe').result.current).toBe(false)
})
