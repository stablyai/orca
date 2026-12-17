// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import WslDriveRuntimeAsks from './WslDriveRuntimeAsks'

const NOW = 1_000_000_000
const YEAR = 365 * 24 * 60 * 60 * 1000
// Stands in for the profile's settings file, so a remount from it is a restart.
let saved: GlobalSettings

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.stubGlobal('api', { ...window.api, wslDriveProject: { mappedDrives: vi.fn(async () => []) } })
  saved = {
    ...getDefaultSettings('/home/test'),
    localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState({ wslHostsAcceptNewWork: false, wslHostServerFiles: 'unknown' })
})

function boot(repoPaths: string[]): void {
  const projects = repoPaths.map((_, i) => ({
    id: `p${i}`,
    displayName: `app${i}`,
    sourceRepoIds: [`r${i}`],
    localWindowsRuntimePreference: undefined
  }))
  const updateSettingsOrThrow = vi.fn(async (updates: Partial<GlobalSettings>) => {
    saved = { ...saved, ...updates }
    useAppStore.setState({ settings: saved })
  })
  useAppStore.setState({
    settings: saved,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the asks read only id, displayName, sourceRepoIds and the runtime preference
    projects: projects as never,
    repos: repoPaths.map((path, i) => ({
      id: `r${i}`,
      path,
      displayName: `app${i}`,
      badgeColor: '#000',
      addedAt: 1
    })),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions only await the save; the stub persists it and applies it to the store
    updateSettingsOrThrow: updateSettingsOrThrow as never
  })
  render(<WslDriveRuntimeAsks />)
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

it('never shows the global card to a WSL-only setup', async () => {
  boot(['\\\\wsl.localhost\\Ubuntu\\home\\me\\app', '\\\\wsl.localhost\\Ubuntu\\home\\me\\lib'])
  await settle()
  expect(screen.queryByTestId('wsl-drive-runtime-ask-global')).toBeNull()
  expect(screen.queryByTestId('wsl-drive-runtime-ask-project')).toBeNull()
})

it('shows the global card once a C: project runs in WSL', async () => {
  boot(['\\\\wsl.localhost\\Ubuntu\\home\\me\\app', 'C:\\src\\app'])
  expect(await screen.findByTestId('wsl-drive-runtime-ask-global')).toBeTruthy()
})

it('hides the global card while WSL hosts take new work: new C: projects already run on Windows', async () => {
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { ...window.api?.runtimeEnvironments, wslHosts: {} },
    wslDriveProject: { mappedDrives: vi.fn(async () => []) }
  })
  saved = { ...saved, experimentalWslHosts: true }
  useAppStore.setState({ wslHostsAcceptNewWork: true, wslHostServerFiles: 'present' })
  boot(['\\\\wsl.localhost\\Ubuntu\\home\\me\\app', 'C:\\src\\app'])
  await settle()
  expect(screen.queryByTestId('wsl-drive-runtime-ask-global')).toBeNull()
})

it('keeps Don’t ask again across a restart, long after a Not now would lapse', async () => {
  boot(['C:\\src\\app'])
  await screen.findByTestId('wsl-drive-runtime-ask-global')
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again' }))
  })
  expect(screen.queryByTestId('wsl-drive-runtime-ask-global')).toBeNull()

  cleanup()
  vi.spyOn(Date, 'now').mockReturnValue(NOW + YEAR)
  boot(['C:\\src\\app'])
  await settle()
  expect(screen.queryByTestId('wsl-drive-runtime-ask-global')).toBeNull()
  // The project's own card still asks after the snooze; only the global one was declined.
  expect(await screen.findByTestId('wsl-drive-runtime-ask-project')).toBeTruthy()
})
