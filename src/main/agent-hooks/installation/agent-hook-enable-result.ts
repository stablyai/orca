import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabledForAgent,
  hasAgentHooksOnDisk
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { lastHookOutcome } from './managed-agent-hook-status-report'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

const targets = (names: unknown) =>
  AGENT_HOOK_WRITE_TARGETS.filter((agent) => Array.isArray(names) && names.includes(agent))

export async function readAgentHookRows(store: HookStore, args: unknown) {
  const agents = readAgentHookAdmission(store.getSettings()) ? targets(args) : []
  const live = agents.length ? await getManagedAgentHookStatuses(agents, store.getSettings()) : []
  const settings = store.getSettings()
  return agents.map((agent) => {
    const status =
      live.find((entry) => entry.agent === agent) ??
      (isAgentStatusHooksEnabledForAgent(settings, agent) ? lastHookOutcome(agent) : undefined)
    return { agent, present: status ? hasAgentHooksOnDisk(status) : null }
  })
}

/** Turns these agents' CLI hooks on or off, merged with the saved selection; returns what failed. */
export async function setAgentHookRow(
  store: HookStore,
  args: unknown
): Promise<AgentHookInstallStatus[]> {
  const agents = targets(field(args, 'agents'))
  const enabled = field(args, 'enabled')
  const admitted = readAgentHookAdmission(store.getSettings())
  const retry = (['saved', 'unsaved'] as const).find((name) => name === field(args, 'retry'))
  const origin = field(args, 'origin') === 'master' ? 'master' : undefined
  const retryRemoval = origin === 'master' && retry === 'saved' && enabled === false
  if (!agents.length || typeof enabled !== 'boolean' || (!admitted && !retryRemoval)) {
    throw new Error('Invalid agent hook row')
  }
  const edit = await saveAgentHookEdit(store, {}, { agents, enabled, origin, retry })
  const statuses = await edit.hookResult
  // A newer choice can supersede this removal.
  return failedAgentHooks(store.getSettings(), statuses, { enabled })
}
