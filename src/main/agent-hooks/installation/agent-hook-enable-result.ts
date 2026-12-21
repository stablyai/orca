import { BrowserWindow } from 'electron'
import {
  isAgentHookInstallFailure,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { prepareAgentHookEdit } from './agent-hook-settings-transition'

type HookStore = Parameters<typeof prepareAgentHookEdit>[0]

// Latest failed install per agent, shared by every window; the agent's next attempt replaces it.
const failures = new Map<string, AgentHookInstallStatus>()

/** Failures of agents still turned on: turning an agent off clears its error. */
export function readAgentHookInstallFailures(store: HookStore): AgentHookInstallStatus[] {
  const settings = store.getSettings()
  for (const [agent, status] of failures) {
    if (!isAgentStatusHooksEnabledForAgent(settings, status.agent)) {
      failures.delete(agent)
    }
  }
  return [...failures.values()]
}

/** Records every attempted agent's outcome, so a later success clears an earlier failure. */
export function publishAgentHookResult(
  store: HookStore,
  statuses: readonly AgentHookInstallStatus[]
): void {
  for (const status of statuses) {
    if (isAgentHookInstallFailure(status)) {
      failures.set(status.agent, status)
    } else {
      failures.delete(status.agent)
    }
  }
  const current = readAgentHookInstallFailures(store)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('agentHooks:installFailures', current)
    }
  }
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(store: HookStore, args: unknown): Promise<void> {
  const record = args !== null && typeof args === 'object' ? args : null
  const name = record ? Reflect.get(record, 'agent') : null
  const agent = typeof name === 'string' ? normalizeAgentHookWriteTarget(name) : null
  const enabled = record ? Reflect.get(record, 'enabled') : null
  const retry = record ? Reflect.get(record, 'retry') === true : false
  if (
    !agent ||
    typeof enabled !== 'boolean' ||
    !store.updateSettingsAndFlush ||
    !readAgentHookAdmission(store.getSettings())
  ) {
    throw new Error('Invalid agent hook row')
  }
  const prepared = prepareAgentHookEdit(store, {}, { agent, enabled })
  const result = await store.updateSettingsAndFlush(
    {},
    {
      notifyListeners: true,
      // Try again reads the choice as it lands, so it never re-adds an agent turned off meanwhile.
      deriveUpdates: (current) =>
        retry && !isAgentStatusHooksEnabledForAgent(current, agent)
          ? {}
          : prepared.deriveUpdates(current)
    }
  )
  publishAgentHookResult(store, await prepared.finish(result, 'runtime').hookResult)
}
