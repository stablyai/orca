import { expect, it } from 'vitest'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { ZcodeStructuredOptions } from './zcode-structured-options'

it('keeps the acknowledged permission across Plan without leaving Plan for a permission pick', async () => {
  let providerMode = 'build'
  let rejectNext = false
  const connection: Pick<ZcodeAppServerConnection, 'request'> = {
    request: async (_method, params) => {
      if (rejectNext) {
        rejectNext = false
        throw new Error('Provider refused the mode')
      }
      providerMode = String(params?.mode)
      return {}
    }
  }
  const options = new ZcodeStructuredOptions()
  // Auto is reserved by the runtime and denied there, so it is no longer a pick Orca writes.
  for (const [permission, mode] of [
    ['accept-edits', 'edit'],
    ['full-access', 'yolo']
  ] as const) {
    await options.write(connection, 'session', 'permissionMode', permission, null)
    await options.write(connection, 'session', 'interactionMode', 'plan', null)
    options.adoptProjectionSettings({ mode: { current: mode } })
    expect(options.live(null).current).toMatchObject({
      interactionMode: 'plan',
      permissionMode: permission
    })
    expect(providerMode).toBe('plan')
    await options.write(connection, 'session', 'interactionMode', 'default', null)
    expect(providerMode).toBe(mode)
    expect(options.live(null).current.permissionMode).toBe(permission)
  }
  await options.write(connection, 'session', 'interactionMode', 'plan', null)
  await expect(
    options.write(connection, 'session', 'permissionMode', 'auto', null)
  ).rejects.toThrow('zcode has no collaboration mode for permission auto')
  expect(options.live(null).current).toMatchObject({
    interactionMode: 'plan',
    permissionMode: 'full-access'
  })
  await options.write(connection, 'session', 'permissionMode', 'ask', null)
  expect(providerMode).toBe('plan')
  options.adoptProjectionSettings({ mode: { current: 'yolo' } })
  expect(options.live(null).current).toMatchObject({
    interactionMode: 'plan',
    permissionMode: 'ask'
  })
  await options.write(connection, 'session', 'interactionMode', 'default', null)
  expect(providerMode).toBe('build')
  expect(options.live(null).current.permissionMode).toBe('ask')
  // A backend still in the reserved Auto mode reads as Ask: the runtime denies calls under it,
  // so the chat must not offer or restore it.
  options.adoptMode('auto')
  await options.write(connection, 'session', 'interactionMode', 'plan', null)
  await options.write(connection, 'session', 'interactionMode', 'default', null)
  expect(providerMode).toBe('build')
  options.adoptMode('auto', true)
  options.adoptProjectionSettings({ mode: { current: 'auto' } })
  expect(options.live(null).current).toMatchObject({
    interactionMode: 'plan',
    permissionMode: 'ask'
  })
  options.adoptMode('build', false)
  expect(options.live(null).current).toMatchObject({
    interactionMode: 'default',
    permissionMode: 'ask'
  })
  options.adoptMode('plan')
  expect(options.live(null).current.interactionMode).toBe('plan')
  options.adoptProjectionSettings({ mode: { current: 'auto' } })
  expect(options.live(null).current).toMatchObject({
    interactionMode: 'default',
    permissionMode: 'ask'
  })
})
