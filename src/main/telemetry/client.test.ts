import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'

const start = vi.hoisted(() => ({
  deferStart: vi.fn(),
  resetStart: vi.fn(),
  takeStart: vi.fn(() => null),
  isStartDeferred: vi.fn(() => false),
  hasSendableHeldCaptures: vi.fn(() => false),
  holdCapture: vi.fn(),
  replayHeld: vi.fn()
}))
const transport = vi.hoisted(() => ({
  buildCommonProps: vi.fn(() => ({})),
  createPostHogClient: vi.fn(() => {
    throw new Error('PostHog must not start while telemetry is unconfigured')
  }),
  shouldOptOutSdkAtInit: vi.fn(() => false)
}))

vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test'
  })
})
vi.mock('./posthog-client-start', () => start)
vi.mock('./posthog-transport', () => transport)

import {
  initTelemetry,
  isTelemetryEnabled,
  persistBannerAcknowledgeWithoutEmitting,
  setOptIn,
  track
} from './client'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements the telemetry surface this test exercises.
const store = {
  getSettings: () => ({
    telemetry: { optedIn: true, installId: 'install', existedBeforeTelemetryRelease: false }
  }),
  updateSettings: vi.fn()
} as unknown as Store

afterEach(() => {
  vi.clearAllMocks()
})

describe('application telemetry', () => {
  it('does not start or transmit even with an official identity, key, and opted-in preference', async () => {
    initTelemetry(store, vi.fn())

    expect(start.deferStart).not.toHaveBeenCalled()
    expect(start.resetStart).not.toHaveBeenCalled()
    expect(transport.createPostHogClient).not.toHaveBeenCalled()
    expect(isTelemetryEnabled()).toBe(false)
    expect(track('telemetry_opted_in', { via: 'settings' })).toBe(false)

    await setOptIn('settings', true)
    await persistBannerAcknowledgeWithoutEmitting()
    expect(store.updateSettings).not.toHaveBeenCalled()
  })
})
