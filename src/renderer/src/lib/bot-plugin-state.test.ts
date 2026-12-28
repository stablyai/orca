// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

const { state } = vi.hoisted(() => ({ state: vi.fn() }))
vi.mock('./bot-connector-host-calls', () => ({ botPluginCalls: () => ({ state }) }))

import { useBotPlugins } from './bot-plugin-state'

afterEach(cleanup)

// A login typed into the fields of the version before would never fit.
it('asks again when a plugin is updated or turned off while the page is open', async () => {
  const app = { pluginKey: 'acme.my-app', app: 'my-app', name: 'My App', fields: [] }
  let pluginChanged = (): void => undefined
  const stop = vi.fn()
  const onChanged = (listener: () => void) => {
    pluginChanged = listener
    return stop
  }
  vi.stubGlobal('api', { plugins: { onChanged } })
  state.mockResolvedValue({ ok: true, value: { apps: [app], accounts: [] } })
  const { result, unmount } = renderHook(() => useBotPlugins(LOCAL_EXECUTION_HOST_ID))
  await vi.waitFor(() => expect(result.current).toMatchObject({ apps: [app] }))

  state.mockResolvedValue({ ok: true, value: { apps: [], accounts: [] } })
  await act(async () => pluginChanged())
  expect(result.current).toMatchObject({ apps: [] })
  unmount()
  expect(stop).toHaveBeenCalled()
})
