// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { renderAccountsLocationSection } from './accounts-pane-location-section'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('sizes the Windows|WSL account-location column at w-52 so equalWidth wrap-anywhere keeps Windows on one line', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
  })
  // SAFETY: renderAccountsLocationSection only reads the location-control fields below.
  const model = {
    accountRuntime: { runtime: 'host', label: 'Windows' },
    updateSettingsOrThrow: vi.fn(async () => {}),
    wslAvailable: true,
    wslCapabilitiesLoading: false,
    wslDistros: ['Ubuntu'],
    wslSupportedPlatform: true
  } as unknown as AccountsPaneSectionModel

  const { container } = render(renderAccountsLocationSection(model)!)

  expect(container.querySelector('.flex.w-52.flex-col.items-stretch')).not.toBeNull()
  expect(container.querySelector('.flex.w-44.flex-col')).toBeNull()
  expect(screen.getByRole('radio', { name: 'Windows' })).toBeTruthy()
  expect(screen.getByRole('radio', { name: 'WSL' })).toBeTruthy()
})
