import { BrowserWindow } from 'electron'
import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { prepareAgentHookEdit, readAgentHookWriteFailures } from './agent-hook-settings-transition'

type HookStore = Parameters<typeof prepareAgentHookEdit>[0]

export function readAgentHookInstallFailures(store: HookStore) {
  return readAgentHookWriteFailures(store.getSettings())
}

/** Sends every window the failures left after a hook write settles. */
export function publishAgentHookResult(store: HookStore): void {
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
  await prepared.finish(result, 'runtime').hookResult
  publishAgentHookResult(store)
}
