import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { PLUGIN_CUSTOM_ACP_API } from '../../../../shared/plugins/workers/plugin-host-api-custom-acp'
import { structuredAgentCommandPlan } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { pluginHostRpc as rpc, type PluginRuntimeRpc } from './plugin-host-runtime-call'

const agentLaunchSettingsAnswer = lazyZodSchema(() =>
  z.object({
    settings: z.object({
      agentCmdOverrides: z.record(z.string(), z.string()).optional()
    })
  })
)

const readCustomAcpCommand = async (
  call: PluginRuntimeRpc,
  signal: AbortSignal | undefined
): Promise<string | null> => {
  const answer = await call('settings.getAgentLaunch', null, signal ? { signal } : {})
  const settings = agentLaunchSettingsAnswer.parse(answer).settings
  const command = settings.agentCmdOverrides?.['custom-acp']?.trim()
  return command ? (structuredAgentCommandPlan(command)?.program ?? command) : null
}

export const PLUGIN_CUSTOM_ACP_HANDLERS: {
  'agent.configureCustomAcp': BoundPluginHostMethod
} = {
  'agent.configureCustomAcp': bind(
    PLUGIN_CUSTOM_ACP_API['agent.configureCustomAcp'],
    async ({ command }, { services, scope }) => {
      const call = rpc(services)
      if (command === undefined) {
        return { command: await readCustomAcpCommand(call, scope.signal) }
      }
      scope.assertActive()
      await call(
        'settings.mutateAgentLaunch',
        {
          type: 'command',
          agent: 'custom-acp',
          value: command?.trim() ? quoteCommandPath(command.trim()) : ''
        },
        {
          ...(scope.signal ? { signal: scope.signal } : {}),
          beforeEffect: () => scope.assertActive()
        }
      )
      return { command: await readCustomAcpCommand(call, scope.signal) }
    }
  )
}

function quoteCommandPath(command: string): string {
  return /\s/.test(command) ? `"${command.replaceAll('"', '\\"')}"` : command
}
