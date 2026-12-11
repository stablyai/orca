// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { MuseAccountsSection } from './MuseAccountsSection'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('advances the observed age as the minute clock ticks', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  setRendererUiLanguage('en')
  const now = Date.now()
  render(
    <MuseAccountsSection
      settings={getDefaultSettings('/fixture')}
      updateSettingsOrThrow={() => {}}
      scopeEnvironmentId={null}
      museRateLimits={{
        provider: 'muse',
        session: {
          usedPercent: 10,
          windowMinutes: 300,
          resetsAt: now + 300_000,
          resetDescription: null
        },
        weekly: null,
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: { observedAtMs: now, probeMode: 'passive' }
      }}
    />
  )
  expect(screen.getByText(/Observed just now/)).toBeTruthy()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(screen.getByText(/Observed 1m ago/)).toBeTruthy()
})
