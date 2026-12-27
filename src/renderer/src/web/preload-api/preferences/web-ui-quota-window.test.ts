// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'

beforeEach(() => {
  localStorage.clear()
  callRuntimeResult.mockReset()
})

it('keeps the latest quota window in the browser and never sends it to the host', async () => {
  const hostWrites: object[] = []
  callRuntimeResult.mockImplementation(async (method, params) => {
    if (method === 'ui.set') {
      hostWrites.push(params)
      throw new Error('offline')
    }
    return { ui: { usageQuotaWindow: '5h' } }
  })

  const ui = createWebUiApi()
  await ui.set({ usageQuotaWindow: 'weekly' })
  await ui.set({ usageQuotaWindow: 'auto' })

  expect(await createWebUiApi().get()).toMatchObject({ usageQuotaWindow: 'auto' })
  expect(hostWrites.filter((write) => 'usageQuotaWindow' in write)).toEqual([])
})
