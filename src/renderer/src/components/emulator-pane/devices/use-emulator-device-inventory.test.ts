// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useEmulatorDeviceInventory } from './use-emulator-device-inventory'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

afterEach(cleanup)

it('does not let an older device list replace or clear a newer one', async () => {
  const older = Promise.withResolvers<unknown>()
  rpc
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce([{ name: 'Pixel', id: 'emulator-5554', state: 'booted' }])
  const errors: unknown[] = []
  const mounted = { current: true }
  const setError = (error: unknown): void => void errors.push(error)
  const { result } = renderHook(() => useEmulatorDeviceInventory('worktree', mounted, setError))

  await act(async () => {
    const first = result.current.refreshDevices()
    await result.current.refreshDevices()
    older.reject(new Error('adb timed out'))
    expect((await first).map((device) => device.udid)).toEqual(['emulator-5554'])
  })

  expect(result.current.devices.map((device) => device.udid)).toEqual(['emulator-5554'])
  expect(errors).toEqual([])
})
