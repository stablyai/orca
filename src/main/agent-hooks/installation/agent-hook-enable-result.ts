import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

const target = (name: unknown) =>
  typeof name === 'string' ? normalizeAgentHookWriteTarget(name) : null

export async function readAgentHookRows(store: HookStore, args: unknown) {
  const names = readAgentHookAdmission(store.getSettings()) && Array.isArray(args) ? args : []
  const agents = [...new Set(names.flatMap((name) => target(name) ?? []))]
  const live = agents.length ? await getManagedAgentHookStatuses(agents) : []
  return agents.map((agent) => {
    const status = live.find((entry) => entry.agent === agent)
    return { agent, present: status ? hasHooksOnDisk(status) : null }
  })
}

function hasHooksOnDisk(status: AgentHookInstallStatus): boolean {
  return status.state === 'installed' || (status.hasManagedEntries ?? status.managedHooksPresent)
}

/** A Settings list row: turns one agent's CLI hooks on or off, merged with the saved selection. */
export async function setAgentHookRow(
  store: HookStore,
  args: unknown
): Promise<AgentHookInstallStatus[]> {
  const agent = target(field(args, 'agent'))
  const enabled = field(args, 'enabled')
  if (!agent || typeof enabled !== 'boolean' || !readAgentHookAdmission(store.getSettings())) {
    throw new Error('Invalid agent hook row')
  }
  const retry = field(args, 'retry') === true
  const edit = await saveAgentHookEdit(store, {}, { agent, enabled, retry })
  return edit.hookResult
}
