// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { MobileEmulatorSettingsPane } from './MobileEmulatorSettingsPane'

const { rpcCallMock } = vi.hoisted(() => ({ rpcCallMock: vi.fn() }))

vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (selector: (state: { settingsSearchQuery: string }) => unknown) =>
    selector({ settingsSearchQuery: '' })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpcCallMock(...args)
}))
vi.mock('./MobileEmulatorAgentControlRow', () => ({
  MobileEmulatorAgentControlRow: () => null
}))

afterEach(() => {
  cleanup()
  rpcCallMock.mockReset()
})

const availabilityCalls = () =>
  rpcCallMock.mock.calls.filter(([, method]) => method === 'emulator.availability')

describe('MobileEmulatorSettingsPane availability probe', () => {
  it('does not probe adb or simctl while the emulator is disabled, and probes once enabled', async () => {
    rpcCallMock.mockResolvedValue({
      platform: 'darwin',
      available: true,
      devices: [],
      simctl: { ok: true },
      serveSim: { ok: true },
      android: { sdkFound: true }
    })
    const settings = { ...getDefaultSettings('/tmp/fixture-home'), mobileEmulatorEnabled: false }
    const updateSettings = vi.fn(async () => {})

    const { rerender } = render(
      <MobileEmulatorSettingsPane settings={settings} updateSettings={updateSettings} />
    )
    expect(availabilityCalls()).toHaveLength(0)

    rerender(
      <MobileEmulatorSettingsPane
        settings={{ ...settings, mobileEmulatorEnabled: true }}
        updateSettings={updateSettings}
      />
    )
    await waitFor(() => expect(availabilityCalls()).toHaveLength(1))
  })
})
