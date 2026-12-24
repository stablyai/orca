import type { RpcContext } from '../runtime/rpc/core'
import { track } from './client'

type HookSettingRpcContext = Pick<
  RpcContext,
  'caller' | 'clientKind' | 'pairedDeviceId' | 'callerScope'
>

function agentHookSettingChangeSource(
  context: HookSettingRpcContext
): 'command_line' | 'paired' | null {
  if (context.caller?.kind === 'desktop') {
    return null
  }
  if (
    context.caller?.kind === 'paired-device' ||
    context.clientKind !== undefined ||
    context.pairedDeviceId !== undefined ||
    context.callerScope?.kind === 'runtime-paired' ||
    context.callerScope?.kind === 'mobile'
  ) {
    return 'paired'
  }
  return 'command_line'
}

export async function updateClientSettingsWithHookTelemetry(
  runtime: Pick<RpcContext['runtime'], 'getClientSettings' | 'updateClientSettings'>,
  params: Parameters<RpcContext['runtime']['updateClientSettings']>[0],
  context: HookSettingRpcContext
) {
  const before =
    params.agentStatusHooksEnabled !== undefined
      ? runtime.getClientSettings().agentStatusHooksEnabled
      : undefined
  const updated = await runtime.updateClientSettings(params)
  if (
    params.agentStatusHooksEnabled !== undefined &&
    updated.agentStatusHooksEnabled === params.agentStatusHooksEnabled &&
    before !== updated.agentStatusHooksEnabled
  ) {
    const source = agentHookSettingChangeSource(context)
    if (source) {
      try {
        track('agent_hook_setting_changed', {
          target: 'all',
          enabled: updated.agentStatusHooksEnabled,
          source
        })
      } catch {
        // Telemetry never breaks settings updates.
      }
    }
  }
  return updated
}
