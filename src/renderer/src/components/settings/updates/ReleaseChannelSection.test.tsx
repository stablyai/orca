// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { ReleaseBuild, ReleaseChannel } from '../../../../../shared/updater/release-channel'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'
import { ReleaseChannelSection } from './ReleaseChannelSection'

const RUNNING_VERSION = '1.4.286-adhoc.20261201194133'
const NEWER_VERSION = '1.4.287-adhoc.20261201201500'

const TWO_BUILDS: ReleaseBuild[] = [
  {
    tag: `v${NEWER_VERSION}`,
    version: NEWER_VERSION,
    channel: 'adhoc',
    name: '1.4.287 · Dec 1, 8:15 PM',
    publishedAt: null,
    releaseUrl: 'https://example.test/release/newer',
    installerUrl: null
  },
  {
    tag: `v${RUNNING_VERSION}`,
    version: RUNNING_VERSION,
    channel: 'adhoc',
    name: '1.4.286 · Dec 1, 7:41 PM',
    publishedAt: null,
    releaseUrl: 'https://example.test/release/running',
    installerUrl: null
  }
]

const originalApi = window.api
const originalUserAgent = navigator.userAgent

function installUpdaterApi(options: {
  version?: string
  builds?: ReleaseBuild[]
  listError?: string
}): { listBuilds: ReturnType<typeof vi.fn> } {
  const version = options.version ?? RUNNING_VERSION
  const listBuilds = vi.fn(async (channel: ReleaseChannel) =>
    options.listError
      ? { ok: false as const, channel, message: options.listError }
      : { ok: true as const, channel, builds: options.builds ?? TWO_BUILDS }
  )
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      ...originalApi,
      platform: { get: () => ({ platform: 'darwin', arch: 'arm64' }) },
      updater: {
        getVersion: async () => version,
        listBuilds,
        check: vi.fn(async () => {}),
        download: vi.fn(async () => {}),
        quitAndInstall: vi.fn(async () => {})
      },
      shell: {
        openUrl: vi.fn(async () => {})
      }
    }
  })
  return { listBuilds }
}

beforeEach(() => {
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    updateStatus: { state: 'not-available' },
    releaseChannelOverride: null
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: originalUserAgent
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: originalApi
  })
})

it('shows Switch + warning for a non-running build, and disables as Running without warning for the running build', async () => {
  installUpdaterApi({ builds: TWO_BUILDS })
  render(
    <TooltipProvider>
      <ReleaseChannelSection />
    </TooltipProvider>
  )

  // First build (non-running) is preselected: Switch is enabled and warning is shown.
  expect(await screen.findByText('Unvetted builds can break. Downgrades allowed.')).toBeTruthy()
  const switchBtn = screen.getByRole('button', { name: 'Switch' })
  expect(switchBtn.hasAttribute('disabled')).toBe(false)
  // Refresh is NOT in the row while builds are present.
  expect(screen.queryByRole('button', { name: 'Refresh build list' })).toBeNull()

  // Open picker: refresh IS present inside the picker's search row.
  fireEvent.click(screen.getByRole('combobox', { name: 'Build' }))
  expect(await screen.findByRole('button', { name: 'Refresh build list' })).toBeTruthy()

  // Select the running build.
  const runningOption = screen.getByRole('option', { name: /1\.4\.286/ })
  fireEvent.click(runningOption)

  // Switch becomes disabled with label "Running", and the warning disappears.
  const runningBtn = await screen.findByRole('button', { name: 'Running' })
  expect(runningBtn.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText('Unvetted builds can break. Downgrades allowed.')).toBeNull()
})

it('shows row Refresh only when the build list is empty or load fails', async () => {
  const { listBuilds } = installUpdaterApi({ builds: [] })
  render(
    <TooltipProvider>
      <ReleaseChannelSection />
    </TooltipProvider>
  )

  const refreshBtn = await screen.findByRole('button', { name: 'Refresh build list' })
  expect(refreshBtn.hasAttribute('disabled')).toBe(false)
  const trigger = screen.getByRole('combobox', { name: 'Build' })
  expect(trigger.hasAttribute('disabled')).toBe(true)
  expect(trigger.textContent).toContain('No builds found')
  const switchBtn = screen.getByRole('button', { name: 'Switch' })
  expect(switchBtn.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText('Unvetted builds can break. Downgrades allowed.')).toBeNull()

  await act(async () => {
    fireEvent.click(refreshBtn)
  })
  await waitFor(() => {
    expect(listBuilds).toHaveBeenCalledWith('adhoc', { force: true })
  })
})

it('toggles the channel switcher on Option-click on the About title, but not on the star button', async () => {
  installUpdaterApi({ builds: TWO_BUILDS })
  render(
    <TooltipProvider>
      <GeneralUpdateSettingsSection headerAction={<button type="button">Star</button>} />
    </TooltipProvider>
  )

  expect(screen.queryByRole('radiogroup', { name: 'Channel' })).toBeNull()

  // Option-click on the header star button must NOT reveal the channel switcher.
  fireEvent.click(screen.getByRole('button', { name: 'Star' }), { altKey: true })
  expect(screen.queryByRole('radiogroup', { name: 'Channel' })).toBeNull()

  // Plain click on the About title must NOT reveal it either.
  const heading = screen.getByRole('heading', { name: 'About' })
  fireEvent.click(heading)
  expect(screen.queryByRole('radiogroup', { name: 'Channel' })).toBeNull()

  // Option-click on the About title reveals it.
  fireEvent.click(heading, { altKey: true })
  expect(await screen.findByRole('radiogroup', { name: 'Channel' })).toBeTruthy()

  // Option-click again hides it.
  fireEvent.click(heading, { altKey: true })
  expect(screen.queryByRole('radiogroup', { name: 'Channel' })).toBeNull()
})
