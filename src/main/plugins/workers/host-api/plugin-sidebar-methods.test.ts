import { afterEach, expect, it, vi } from 'vitest'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from '../../view/plugin-host-renderer-actions'
import { pluginHostCallRevoked } from './plugin-host-call-scope'
import { executePluginHostCall, type ExecutePluginHostCallInput } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'

const read = 'sidebar.readRight'
const write = 'sidebar.setRightOpen'

function call(method: string, params?: unknown, options?: Partial<ExecutePluginHostCallInput>) {
  return executePluginHostCall({
    pluginId: 'sample.notes',
    surface: 'worker',
    grantedCapabilities: ['workspace:read', 'workspace:write'],
    audit: { record: async () => {} },
    services: bindPluginHostServices({
      pluginsDataDir: '',
      renderer: getPluginHostRendererActions(),
      delegate: {
        resolveActiveWorktreeContext: async () => null,
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false })
      }
    }),
    method,
    params,
    ...options
  })
}

afterEach(() => {
  setPluginHostRendererRequest(null)
  vi.useRealTimers()
})

it('reads live visibility on every surface without exposing the mutation result or allowing frame writes', async () => {
  let open = true
  setPluginHostRendererRequest(async () => ({
    ok: true,
    requestId: 'view',
    rightSidebar: { open, changed: false }
  }))
  for (const surface of ['worker', 'panel', 'editor'] as const) {
    const value = await call(read, undefined, { surface, grantedCapabilities: ['workspace:read'] })
    expect(value).toEqual({ ok: true, value: { open } })
    if (surface !== 'worker') {
      expect(await call(write, { open: true }, { surface })).toMatchObject({
        code: 'not_permitted'
      })
    }
    open = !open
  }
})

it('rejects missing grants, unexpected fields and non-boolean visibility before reaching the renderer', async () => {
  const send = vi.fn(() => null)
  setPluginHostRendererRequest(send)
  expect(await call(read, {}, { grantedCapabilities: ['workspace:write'] })).toMatchObject({
    code: 'capability_denied'
  })
  expect(
    await call(write, { open: true }, { grantedCapabilities: ['workspace:read'] })
  ).toMatchObject({
    code: 'capability_denied'
  })
  expect(await call(read, { open: true })).toMatchObject({ code: 'invalid_params' })
  for (const params of [undefined, {}, { open: 'false' }, { open: false, tab: 'checks' }]) {
    expect(await call(write, params)).toMatchObject({ code: 'invalid_params' })
  }
  expect(send).not.toHaveBeenCalled()
})

it('does not write without audit or when approval is lost during the intent record', async () => {
  const send = vi.fn(() => null)
  setPluginHostRendererRequest(send)
  expect(await call(write, { open: false }, { audit: undefined })).toMatchObject({
    code: 'unavailable'
  })
  let approved = true
  const outcomes: string[] = []
  const result = await call(
    write,
    { open: false },
    {
      audit: {
        record: async ({ outcome }) => {
          outcomes.push(outcome)
          approved = false
        }
      },
      scope: {
        assertActive: () => {
          if (!approved) {
            throw pluginHostCallRevoked()
          }
        }
      }
    }
  )
  expect(result).toMatchObject({ code: 'consent_required' })
  expect(outcomes).toEqual(['attempt', 'error'])
  expect(send).not.toHaveBeenCalled()
})

it('distinguishes an absent or unavailable window from a missing state reply', async () => {
  expect(await call(read)).toMatchObject({ code: 'unavailable' })
  expect(await call(write, { open: true })).toMatchObject({ code: 'unavailable' })
  setPluginHostRendererRequest(async () => ({
    requestId: 'view',
    ok: false,
    code: 'action_unavailable',
    message: 'No sidebar'
  }))
  expect(await call(write, { open: true })).toMatchObject({ code: 'unavailable' })
  setPluginHostRendererRequest(async () => ({ requestId: 'view', ok: true }))
  expect(await call(read)).toMatchObject({ code: 'action_failed' })
})

it('sends an explicit close, audits it and preserves the renderer’s no-op result', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(10_000)
  const outcomes: string[] = []
  setPluginHostRendererRequest(async (request) => {
    if (
      request.kind !== 'set-right-sidebar-open' ||
      request.open ||
      !(request.expiresAt > 10_000)
    ) {
      throw new Error('Expected an unexpired close request')
    }
    return { requestId: 'view', ok: true, rightSidebar: { open: false, changed: false } }
  })
  const result = await call(
    write,
    { open: false },
    {
      grantedCapabilities: ['workspace:write'],
      audit: {
        record: async ({ outcome }) => {
          outcomes.push(outcome)
        }
      }
    }
  )
  expect(result).toEqual({ ok: true, value: { open: false, changed: false } })
  expect(outcomes).toEqual(['attempt', 'ok'])
})
