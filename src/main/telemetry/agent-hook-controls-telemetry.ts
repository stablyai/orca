import type { AgentHookWriteTarget } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookSettingChangeSource } from '../../shared/telemetry/schemas/telemetry-agent-hook-controls-event-schemas'
import { getActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import { track } from './client'

function agentHookRpcSettingSource(): AgentHookSettingChangeSource | null {
  switch (getActiveRpcCaller()?.kind) {
    case 'desktop':
      return 'desktop'
    case 'local-cli':
      return 'command_line'
    case 'paired-device':
      return 'paired'
    case undefined:
      return null
  }
}

export function trackAgentHookMasterSettingUpdate(
  before: { agentStatusHooksEnabled?: boolean },
  after: { agentStatusHooksEnabled?: boolean },
  updates: { agentStatusHooksEnabled?: boolean },
  source?: AgentHookSettingChangeSource | null
): void {
  if (source === null || typeof updates.agentStatusHooksEnabled !== 'boolean') {
    return
  }
  const enabled = after.agentStatusHooksEnabled !== false
  if ((before.agentStatusHooksEnabled !== false) === enabled) {
    return
  }
  const resolvedSource = source === undefined ? agentHookRpcSettingSource() : source
  if (!resolvedSource) {
    return
  }
  try {
    track('agent_hook_setting_changed', { target: 'all', enabled, source: resolvedSource })
  } catch {
    // Telemetry never breaks settings persistence.
  }
}

export function trackAgentHookRowSettingChange(
  agent: AgentHookWriteTarget,
  enabled: boolean
): void {
  try {
    track('agent_hook_setting_changed', { target: 'agent', agent, enabled, source: 'desktop' })
  } catch {
    // Telemetry never breaks settings persistence.
  }
}
