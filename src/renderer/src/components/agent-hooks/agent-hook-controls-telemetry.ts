import { track } from '@/diagnostics/telemetry/telemetry'
import {
  normalizeAgentHookWriteTarget,
  type AgentHookWriteTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookEdit,
  AgentHookNotice,
  AgentHookNoticeSource
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export type AgentHookNoticeContext = {
  source: AgentHookNoticeSource
  agent?: AgentHookWriteTarget
}

export type AgentHookNoticeAction = 'shown' | 'settings' | 'turn_off' | 'got_it'
export type AgentHookSettingChangeSource = 'settings' | 'notice'

export function noticeTelemetryContext(
  notice: Extract<AgentHookNotice, { kind: 'on' }>
): AgentHookNoticeContext {
  const agent = notice.agent ? normalizeAgentHookWriteTarget(notice.agent) : null
  return agent ? { source: notice.source, agent } : { source: notice.source }
}

export function trackAgentHookNotice(
  action: AgentHookNoticeAction,
  context: AgentHookNoticeContext
): void {
  track('agent_hook_notice', { action, ...context })
}

export function trackAgentHookRowSettingChanged(edit: AgentHookEdit): void {
  if ((edit.origin ?? 'row') !== 'row' || edit.retry === 'saved') {
    return
  }
  for (const agent of edit.agents) {
    const target = normalizeAgentHookWriteTarget(agent)
    if (target) {
      track('agent_hook_setting_changed', {
        target: 'agent',
        agent: target,
        enabled: edit.enabled,
        source: 'settings'
      })
    }
  }
}

export function trackAgentHookAllSettingChanged(
  before: Pick<GlobalSettings, 'agentStatusHooksEnabled'> | null | undefined,
  persisted: Pick<GlobalSettings, 'agentStatusHooksEnabled'> | null | undefined,
  enabled: boolean,
  source: AgentHookSettingChangeSource
): void {
  const wasEnabled = before ? before.agentStatusHooksEnabled !== false : undefined
  if (
    persisted &&
    (persisted.agentStatusHooksEnabled !== false) === enabled &&
    wasEnabled !== enabled
  ) {
    track('agent_hook_setting_changed', { target: 'all', enabled, source })
  }
}
