import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import { pluginHookWanted, runPluginHook } from '../../plugins/hooks/plugin-hook-dispatch'
import type { AgentHookServerState } from '../server/server-state'
import type { AgentHookMainCallbackMethod } from './agent-hook-host-protocol'

export type AgentHookMainRpcTarget = {
  onStartupPromptClaim:
    | ((body: unknown) => boolean | 'pending' | Promise<boolean | 'pending'>)
    | null
  terminalPaneLifecycle: AgentHookServerState['terminalPaneLifecycle']
}

/** Handles rare host -> main callbacks for main-owned features (plugins, startup prompt claims, PTY checks). */
export async function dispatchAgentHookHostMainRpc(
  target: AgentHookMainRpcTarget,
  method: AgentHookMainCallbackMethod,
  args: unknown[]
): Promise<unknown> {
  switch (method) {
    case 'startupPromptClaim':
      return await target.onStartupPromptClaim?.(args[0])
    case 'toolPluginHook': {
      const event = args[0] as 'agent.tool.before' | 'agent.tool.after'
      const payload = args[1]
      if (!pluginHookWanted(event)) {
        return { kind: 'continue', payload }
      }
      try {
        const decided = await runPluginHook(
          event,
          PLUGIN_HOOK_SPECS[event].payload,
          payload as never
        )
        return { kind: 'continue', payload: decided }
      } catch (error) {
        if (error && typeof error === 'object' && 'data' in error) {
          const data = (error as { data?: { pluginKey?: string; reason?: string } }).data
          return {
            kind: 'deny',
            pluginKey: data?.pluginKey ?? 'plugin',
            reason: data?.reason ?? 'denied'
          }
        }
        return { kind: 'continue', payload }
      }
    }
    case 'terminalLifecycle.confirmProcessExit':
      return (
        (await target.terminalPaneLifecycle?.confirmProcessExit?.(
          args[0] as string,
          args[1] as string
        )) ?? null
      )
    case 'terminalLifecycle.confirmShellAlone':
      return (
        (await target.terminalPaneLifecycle?.confirmShellAlone?.(
          args[0] as string,
          args[1] as string | undefined
        )) ?? null
      )
    case 'terminalLifecycle.modelWaitElapsed':
      return (
        (await target.terminalPaneLifecycle?.modelWaitElapsed?.(
          args[0] as string,
          args[1] as never
        )) ?? false
      )
    case 'terminalLifecycle.retireSavedRecord':
      return target.terminalPaneLifecycle?.retireSavedRecord?.(args[0] as string, args[1] as number)
    case 'terminalLifecycle.agentExited':
      target.terminalPaneLifecycle?.agentExited?.(args[0] as string)
      return undefined
  }
}
