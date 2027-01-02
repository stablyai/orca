// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useHostSetting } from './use-host-setting'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

const SERVER: RuntimeClientTarget = { kind: 'environment', environmentId: 'build-box' }
const reply = (agentDefaultSurface: 'chat' | 'terminal') => ({
  settings: { agentDefaultSurface, hostSettingWrites: ['agentDefaultSurface'] }
})

const useAgentSurface = (owner: RuntimeClientTarget, available = true) =>
  useHostSetting({
    owner,
    available,
    settingKey: 'agentDefaultSurface',
    localSettings: {},
    updateLocalSettings: () => {},
    updateFailedMessage: ''
  })

afterEach(cleanup)

it('ends on the saved value when the server answers a read with the old one before the save', async () => {
  const save = Promise.withResolvers<unknown>()
  vi.mocked(callRuntimeRpc).mockImplementation((_target, method) =>
    method === 'settings.update' ? save.promise : Promise.resolve(reply('chat'))
  )
  const { result, rerender } = renderHook<ReturnType<typeof useAgentSurface>, RuntimeClientTarget>(
    (owner) => useAgentSurface(owner),
    { initialProps: SERVER }
  )
  await act(async () => {})
  expect(result.current.setting).toEqual({ state: 'ready', value: 'chat' })

  act(() => void result.current.update('terminal'))
  rerender({ kind: 'local' })
  rerender(SERVER)
  await act(async () => {})
  await act(async () => save.resolve(reply('terminal')))
  expect(result.current.setting).toEqual({ state: 'ready', value: 'terminal' })
})

it('shows only a fresh answer after the server went offline and refused a save', async () => {
  const save = Promise.withResolvers<unknown>()
  const reread = Promise.withResolvers<unknown>()
  let reads = 0
  vi.mocked(callRuntimeRpc).mockImplementation((_target, method) => {
    if (method === 'settings.update') {
      return save.promise
    }
    reads += 1
    return reads === 1 ? Promise.resolve(reply('chat')) : reread.promise
  })
  const { result, rerender } = renderHook(
    (available: boolean) => useAgentSurface(SERVER, available),
    {
      initialProps: true
    }
  )
  await act(async () => {})
  act(() => void result.current.update('terminal'))
  rerender(false)
  await act(async () => save.reject(new Error('offline')))

  rerender(true)
  expect(result.current.setting).toEqual({ state: 'loading' })
  await act(async () => reread.resolve(reply('chat')))
  expect(result.current.setting).toEqual({ state: 'ready', value: 'chat' })
})
