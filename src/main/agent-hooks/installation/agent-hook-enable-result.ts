import { BrowserWindow } from 'electron'
import {
  AGENT_HOOK_WRITE_TARGETS,
  isAgentHookInstallFailure,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  type AgentHookEnableResult,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { saveAgentHookEdit } from './agent-hook-settings-transition'

export function sendAgentHookEnableResult(
  agents: readonly AgentHookWriteTarget[],
  statuses: readonly AgentHookInstallStatus[]
): void {
  if (agents.length === 0) {
    return
  }
  const result: AgentHookEnableResult = {
    agents: [...agents],
    failures: statuses.filter(isAgentHookInstallFailure)
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('agentHooks:enableResult', result)
    }
  }
}

/** A master command settles every agent; a Chat to CLI switch reports only the agents that failed. */
export function sendSettingsHookResult(
  edit: Partial<GlobalSettings>,
  failures: readonly AgentHookInstallStatus[]
): void {
  sendAgentHookEnableResult(
    'agentStatusHooksEnabled' in edit
      ? AGENT_HOOK_WRITE_TARGETS
      : failures.map((status) => status.agent),
    failures
  )
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(
  store: Parameters<typeof saveAgentHookEdit>[0],
  args: unknown
): Promise<void> {
  const agent =
    args !== null && typeof args === 'object' && typeof Reflect.get(args, 'agent') === 'string'
      ? normalizeAgentHookWriteTarget(Reflect.get(args, 'agent'))
      : null
  const enabled = args !== null && typeof args === 'object' ? Reflect.get(args, 'enabled') : null
  if (!agent || typeof enabled !== 'boolean' || !readAgentHookAdmission(store.getSettings())) {
    throw new Error('Invalid agent hook row')
  }
  const { hookResult } = await saveAgentHookEdit(store, {}, { agent, enabled })
  sendAgentHookEnableResult([agent], await hookResult)
}
