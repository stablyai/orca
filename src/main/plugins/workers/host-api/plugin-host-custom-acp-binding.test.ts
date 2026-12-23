import { expect, it } from 'vitest'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import { createPluginServiceHostCall } from '../../runtime/plugin-service-host-call'

function commandValue(params: unknown): string {
  if (typeof params !== 'object' || params === null || !('value' in params)) {
    throw new Error('invalid agent launch mutation')
  }
  if (typeof params.value !== 'string') {
    throw new Error('invalid agent launch mutation')
  }
  return params.value
}

it('reads and updates only the Custom ACP command override', async () => {
  let command: string | undefined
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      callRuntime: async (method, params) => {
        if (method === 'settings.getAgentLaunch') {
          return { settings: { agentCmdOverrides: command ? { 'custom-acp': command } : {} } }
        }
        if (method === 'settings.mutateAgentLaunch') {
          if (
            typeof params !== 'object' ||
            params === null ||
            !('value' in params) ||
            typeof params.value !== 'string'
          ) {
            throw new Error('invalid agent launch mutation')
          }
          command = params.value
            ? params.value.replace(/^"|"$/g, '').replaceAll('\\"', '"')
            : undefined
          return { settings: { agentCmdOverrides: command ? { 'custom-acp': command } : {} } }
        }
        throw new Error(`unexpected runtime method: ${method}`)
      }
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:configure'],
    services,
    audit: { record: async () => undefined },
    scope: { assertActive() {} }
  }))

  await expect(
    hostCall('local.custom-acp', 'agent.configureCustomAcp', {}, 'worker')
  ).resolves.toEqual({
    ok: true,
    value: { command: null }
  })
  await expect(
    hostCall(
      'local.custom-acp',
      'agent.configureCustomAcp',
      { command: '/Users/leo/.local/bin/star' },
      'worker'
    )
  ).resolves.toEqual({
    ok: true,
    value: { command: '/Users/leo/.local/bin/star' }
  })
})

it('keeps spaces in an executable path within one command token', async () => {
  let command: string | undefined
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      callRuntime: async (method, params) => {
        if (method === 'settings.getAgentLaunch') {
          return { settings: { agentCmdOverrides: command ? { 'custom-acp': command } : {} } }
        }
        if (method === 'settings.mutateAgentLaunch') {
          command = commandValue(params)
          return { settings: { agentCmdOverrides: { 'custom-acp': command } } }
        }
        throw new Error(`unexpected runtime method: ${method}`)
      }
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:configure'],
    services,
    audit: { record: async () => undefined },
    scope: { assertActive() {} }
  }))

  await expect(
    hostCall(
      'local.custom-acp',
      'agent.configureCustomAcp',
      { command: '/opt/Custom Agent/bin/acp' },
      'worker'
    )
  ).resolves.toEqual({
    ok: true,
    value: { command: '/opt/Custom Agent/bin/acp' }
  })
})
