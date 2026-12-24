import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent,
  hasAgentHooksOnDisk
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { lastHookOutcome, removalStillFailed } from './managed-agent-hook-status-report'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses, managedWork } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

const targets = (names: unknown) =>
  AGENT_HOOK_WRITE_TARGETS.filter((agent) => Array.isArray(names) && names.includes(agent))

export async function readAgentHookRows(store: HookStore, args: unknown) {
  // Off is saved before its removal runs; reading sooner would show hooks about to go.
  if (!isAgentStatusHooksEnabled(store.getSettings())) {
    await managedWork
  }
  const agents = readAgentHookAdmission(store.getSettings()) ? targets(args) : []
  const live = agents.length ? await getManagedAgentHookStatuses(agents) : []
  const settings = store.getSettings()
  return agents.map((agent) => {
    const wanted = isAgentStatusHooksEnabledForAgent(settings, agent)
    const read = live.find((entry) => entry.agent === agent)
    if (read && !wanted && removalStillFailed(read)) {
      return { agent, present: true }
    }
    const status = read ?? (wanted ? lastHookOutcome(agent) : undefined)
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
  if (!agents.length || typeof enabled !== 'boolean' || !admitted) {
    throw new Error('Invalid agent hook row')
  }
  const retry = (['saved', 'unsaved'] as const).find((name) => name === field(args, 'retry'))
  const origin = (['master', 'surface'] as const).find((name) => name === field(args, 'origin'))
  const edit = await saveAgentHookEdit(store, {}, { agents, enabled, origin, retry })
  const statuses = await edit.hookResult
  // Read afterwards, so an install that a newer choice stopped is not a failure.
  return failedAgentHooks(store.getSettings(), statuses, { enabled, origin })
}
