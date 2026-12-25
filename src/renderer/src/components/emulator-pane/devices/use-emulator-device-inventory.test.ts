// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useEmulatorDeviceInventory } from './use-emulator-device-inventory'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/lib/simulator/runtime/emulator-runtime-target', () => ({
  emulatorRuntimeTarget: () => ({ kind: 'local' })
}))

afterEach(cleanup)

it('keeps the newer device list when an older refresh answers last', async () => {
  const answers: ((value: unknown) => void)[] = []
  rpc.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
  const { result } = renderHook(() => useEmulatorDeviceInventory('wt', { current: true }, () => {}))
  let slow!: Promise<unknown>
  let fast!: Promise<unknown>
  act(() => {
    slow = result.current.refreshDevices()
    fast = result.current.refreshDevices('pixel')
  })
  await act(async () => {
    answers[1]?.([{ id: 'pixel', name: 'Pixel', state: 'booted' }])
    await fast
    answers[0]?.([{ id: 'pixel', name: 'Pixel', state: 'shutdown' }])
    await slow
  })
  expect(result.current.devices.map((device) => device.state)).toEqual(['Booted'])
})
