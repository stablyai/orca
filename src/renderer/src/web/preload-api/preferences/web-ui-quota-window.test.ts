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

it('saves the quota window locally without breaking a mixed write to an older host', async () => {
  let hostWidth = 240
  callRuntimeResult.mockImplementation(async (method, params) => {
    if (method === 'ui.set') {
      if ('usageQuotaWindow' in params) {
        throw new Error('Unrecognized UI preference')
      }
      hostWidth = params.sidebarWidth
    }
    return { ui: { sidebarWidth: hostWidth } }
  })

  await createWebUiApi().setWithAck?.({ usageQuotaWindow: 'weekly', sidebarWidth: 320 })

  expect(await createWebUiApi().get()).toMatchObject({
    usageQuotaWindow: 'weekly',
    sidebarWidth: 320
  })
  expect(hostWidth).toBe(320)
})

it('settles a browser-only choice while the host is unreachable, but still reports lost host writes', async () => {
  callRuntimeResult.mockRejectedValue(new Error('offline'))
  const ui = createWebUiApi()

  await ui.setWithAck?.({ usageQuotaWindow: 'weekly' })

  expect(await createWebUiApi().get()).toMatchObject({ usageQuotaWindow: 'weekly' })
  await expect(ui.setWithAck?.({ sidebarWidth: 320 })).rejects.toThrow('offline')
})
