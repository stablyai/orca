import { BrowserWindow } from 'electron'
import {
  isAgentHookInstallFailure,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  type AgentHookEnableResult,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { Store } from '../../persistence/loading-store/store'

export function sendAgentHookEnableResult(
  originWebContentsId: number | undefined,
  agents: readonly AgentHookWriteTarget[],
  enabled: boolean,
  statuses: readonly AgentHookInstallStatus[]
): void {
  if (agents.length === 0) {
    return
  }
  const failures = enabled ? statuses.filter(isAgentHookInstallFailure) : []
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      const result: AgentHookEnableResult = {
        agents: [...agents],
        enabled,
        failures,
        initiatedHere: window.webContents.id === originWebContentsId
      }
      window.webContents.send('agentHooks:enableResult', result)
    }
  }
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(
  store: Store,
  args: unknown,
  originWebContentsId: number
): Promise<void> {
  const agent =
    args !== null && typeof args === 'object' && typeof Reflect.get(args, 'agent') === 'string'
      ? normalizeAgentHookWriteTarget(Reflect.get(args, 'agent'))
      : null
  const enabled = args !== null && typeof args === 'object' ? Reflect.get(args, 'enabled') : null
  if (!agent || typeof enabled !== 'boolean' || !readAgentHookAdmission(store.getSettings())) {
    throw new Error('Invalid agent hook row')
  }
  const { saveAgentHookEdit } = await import('./agent-hook-settings-transition')
  const saved = await saveAgentHookEdit(store, {}, undefined, { agent, enabled })
  sendAgentHookEnableResult(originWebContentsId, saved.targets, enabled, saved.statuses)
}
