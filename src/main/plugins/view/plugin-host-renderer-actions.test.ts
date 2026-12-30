import { afterEach, expect, it, vi } from 'vitest'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'

afterEach(() => {
  vi.useRealTimers()
  setPluginHostRendererRequest(null)
})

it('lets a workspace catalog wait use its 15 second renderer budget', async () => {
  vi.useFakeTimers()
  setPluginHostRendererRequest(
    (_body, timeoutMs = 10_000) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('renderer request timed out')), timeoutMs)
        setTimeout(() => {
          clearTimeout(timeout)
          resolve({ requestId: 'request-1', ok: true })
        }, 11_000)
      })
  )

  const waiting = getPluginHostRendererActions()!.waitForWslHostWorkspace(
    'workspace-1',
    null,
    15_000
  )
  const assertion = expect(waiting).resolves.toBeUndefined()
  await vi.advanceTimersByTimeAsync(11_000)

  await assertion
})

it('reports a renderer workspace catalog miss as temporarily unavailable', async () => {
  setPluginHostRendererRequest(async () => ({
    requestId: 'request-1',
    ok: false,
    code: 'workspace_not_found',
    message: 'This window does not list that folder.'
  }))

  await expect(
    getPluginHostRendererActions()!.openWslHostWorkspace('workspace-1', null)
  ).rejects.toMatchObject({ code: 'unavailable' })
})
