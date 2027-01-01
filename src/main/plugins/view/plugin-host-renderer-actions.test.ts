import { afterEach, expect, it, vi } from 'vitest'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'
import { UNSCOPED_PLUGIN_HOST_CALL } from '../workers/host-api/plugin-host-call-scope'

const pluginKey = 'acme.issues'

function actions() {
  return getPluginHostRendererActions(pluginKey, UNSCOPED_PLUGIN_HOST_CALL)!
}

afterEach(() => {
  vi.useRealTimers()
  setPluginHostRendererRequest(null)
})

it('lets a workspace catalog wait use its 15 second renderer budget', async () => {
  vi.useFakeTimers()
  setPluginHostRendererRequest(
    (_body, _pluginKey, _scope, timeoutMs = 10_000) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('renderer request timed out')), timeoutMs)
        setTimeout(() => {
          clearTimeout(timeout)
          resolve({ requestId: 'request-1', ok: true })
        }, 11_000)
      })
  )

  const waiting = actions().waitForWslHostWorkspace('workspace-1', null, 15_000)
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

  await expect(actions().openWslHostWorkspace('workspace-1', null)).rejects.toMatchObject({
    code: 'unavailable'
  })
})

it('keeps the plugin scope, extended renderer budget, and cancellation signal together', async () => {
  const controller = new AbortController()
  const scope = { assertActive: vi.fn(), signal: controller.signal }
  setPluginHostRendererRequest(async (body, seenPluginKey, seenScope, timeoutMs, signal) => {
    expect(body.kind).toBe('wait-for-wsl-host-workspace')
    expect(seenPluginKey).toBe(pluginKey)
    expect(seenScope).toBe(scope)
    expect(timeoutMs).toBe(15_500)
    expect(signal).toBe(controller.signal)
    return { requestId: 'request-1', ok: true }
  })

  await getPluginHostRendererActions(pluginKey, scope)!.waitForWslHostWorkspace(
    'workspace-1',
    null,
    15_000,
    controller.signal
  )

  expect(scope.assertActive).toHaveBeenCalledTimes(2)
})
