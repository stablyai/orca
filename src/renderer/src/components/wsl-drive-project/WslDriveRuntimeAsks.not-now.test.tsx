// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import WslDriveRuntimeAsks from './WslDriveRuntimeAsks'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// The card mounts with one clock, and Not now is clicked an hour later.
it('hides every ask in the same session once Not now is saved', async () => {
  const mountedAt = 1_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(mountedAt)
  vi.stubGlobal('api', { ...window.api, wslDriveProject: { mappedDrives: vi.fn(async () => []) } })
  const updateSettingsOrThrow = vi.fn(async (updates: Partial<GlobalSettings>) => {
    const settings = useAppStore.getState().settings
    useAppStore.setState({ settings: settings ? { ...settings, ...updates } : settings })
  })
  const project = {
    id: 'p',
    displayName: 'app',
    sourceRepoIds: ['r'],
    localWindowsRuntimePreference: undefined
  }
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the asks read only id, displayName, sourceRepoIds and the runtime preference
    projects: [project] as never,
    repos: [{ id: 'r', path: 'C:\\src\\app', displayName: 'app', badgeColor: '#000', addedAt: 1 }],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Not now only awaits the save; the stub applies it to the store
    updateSettingsOrThrow: updateSettingsOrThrow as never
  })
  render(<WslDriveRuntimeAsks />)
  await screen.findByTestId('wsl-drive-runtime-ask-global')
  clock.mockReturnValue(mountedAt + 60 * 60 * 1000)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  })
  expect(updateSettingsOrThrow).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('wsl-drive-runtime-ask-global')).toBeNull()
  expect(screen.queryByTestId('wsl-drive-runtime-ask-project')).toBeNull()
})
