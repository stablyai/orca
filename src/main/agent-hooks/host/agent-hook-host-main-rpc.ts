import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../plugins/hooks/plugin-hook-dispatch'
import type { AgentHookServerState } from '../server/server-state'
import type { AgentHookMainCallbackRequest } from './agent-hook-host-protocol'

export type AgentHookMainRpcTarget = {
  onStartupPromptClaim:
    | ((body: unknown) => boolean | 'pending' | Promise<boolean | 'pending'>)
    | null
  terminalPaneLifecycle: AgentHookServerState['terminalPaneLifecycle']
}

/** Handles rare host -> main callbacks for main-owned features (plugins, startup prompt claims, PTY checks). */
export async function dispatchAgentHookHostMainRpc(
  target: AgentHookMainRpcTarget,
  request: AgentHookMainCallbackRequest
): Promise<unknown> {
  switch (request.method) {
    case 'startupPromptClaim':
      return await target.onStartupPromptClaim?.(request.body)
    case 'toolPluginHook': {
      const { event, payload } = request
      if (!pluginHookWanted(event)) {
        return { kind: 'continue', payload }
      }
      const schema = PLUGIN_HOOK_SPECS[event].payload
      const parsed = schema.safeParse(payload)
      if (!parsed.success) {
        return { kind: 'continue', payload }
      }
      try {
        const decided = await runPluginHook(event, schema, parsed.data)
        return { kind: 'continue', payload: decided }
      } catch (error) {
        if (error instanceof PluginHookDeniedError) {
          return {
            kind: 'deny',
            pluginKey: error.pluginKey,
            reason: error.reason
          }
        }
        return { kind: 'continue', payload }
      }
    }
    case 'terminalLifecycle.confirmProcessExit':
      return (
        (await target.terminalPaneLifecycle?.confirmProcessExit?.(
          request.paneKey,
          request.agent
        )) ?? null
      )
    case 'terminalLifecycle.confirmShellAlone':
      return (
        (await target.terminalPaneLifecycle?.confirmShellAlone?.(request.paneKey, request.agent)) ??
        null
      )
    case 'terminalLifecycle.modelWaitElapsed':
      return (
        (await target.terminalPaneLifecycle?.modelWaitElapsed?.(request.paneKey, request.wait)) ??
        false
      )
    case 'terminalLifecycle.retireSavedRecord':
      return target.terminalPaneLifecycle?.retireSavedRecord?.(request.paneKey, request.exitedAt)
    case 'terminalLifecycle.agentExited':
      target.terminalPaneLifecycle?.agentExited?.(request.paneKey)
      return undefined
  }
}
