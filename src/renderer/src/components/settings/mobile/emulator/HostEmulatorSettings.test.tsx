// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HostEmulatorSettings } from './HostEmulatorSettings'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('./MobileEmulatorSettingsPane', () => ({
  MobileEmulatorSettingsPane: ({
    settings,
    updateSettings
  }: {
    settings: EmulatorHostPreferences
    updateSettings: (patch: Partial<EmulatorHostPreferences>) => Promise<void>
  }) => (
    <button onClick={() => void updateSettings({ mobileEmulatorEnabled: false })}>
      {settings.androidSdkPath}
    </button>
  )
}))
afterEach(cleanup)
it('keeps late inventory and preference responses from a previously selected host out of the page', async () => {
  const first = Promise.withResolvers<unknown>()
  rpc.mockImplementation((target, method) => {
    if (method === 'emulator.updateHostPreferences') {
      return Promise.resolve({})
    }
    return target.environmentId === 'first'
      ? first.promise
      : Promise.resolve({ settings: { androidSdkPath: '/second/sdk' }, projects: [] })
  })
  const page = (id: string) => (
    <HostEmulatorSettings
      page="mobile"
      hostName={id}
      settings={{}}
      scope={{ available: true, target: { kind: 'environment', environmentId: id } }}
    />
  )
  const { rerender } = render(page('first'))
  rerender(page('second'))
  const button = await screen.findByRole('button', { name: '/second/sdk' })
  await act(async () => first.resolve({ settings: { androidSdkPath: '/first/sdk' }, projects: [] }))
  expect(screen.queryByText('/first/sdk')).toBeNull()
  fireEvent.click(button)
  expect(rpc).toHaveBeenLastCalledWith(
    { kind: 'environment', environmentId: 'second' },
    'emulator.updateHostPreferences',
    { mobileEmulatorEnabled: false }
  )
})
