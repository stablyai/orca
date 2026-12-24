import { readFile } from 'node:fs/promises'
import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  failedAgentHooks,
  isAgentStatusHooksEnabledForAgent,
  hasAgentHooksOnDisk
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { scanText } from './local-agent-hook-footprint-markers'
import { lastHookOutcome } from './managed-agent-hook-status-report'
import { saveAgentHookEdit } from './agent-hook-settings-transition'
import { getManagedAgentHookStatuses } from './managed-agent-hook-controls'

type HookStore = Parameters<typeof saveAgentHookEdit>[0]

const field = (args: unknown, key: string): unknown =>
  args !== null && typeof args === 'object' ? Reflect.get(args, key) : undefined

const targets = (names: unknown) =>
  AGENT_HOOK_WRITE_TARGETS.filter((agent) => Array.isArray(names) && names.includes(agent))

/** A settings file with a syntax error can still hold Orca's hooks. */
async function findHooksInDamagedFile(status: AgentHookInstallStatus) {
  const damaged = status.state === 'error' && status.configPath
  const text = damaged ? await readFile(damaged, 'utf8').catch(() => '') : ''
  return scanText(text) === 'present' ? { ...status, hasManagedEntries: true } : status
}

export async function readAgentHookRows(store: HookStore, args: unknown) {
  const agents = readAgentHookAdmission(store.getSettings()) ? targets(args) : []
  const statuses = agents.length ? await getManagedAgentHookStatuses(agents) : []
  const live = await Promise.all(statuses.map(findHooksInDamagedFile))
  const settings = store.getSettings()
  return agents.map((agent) => {
    const status =
      live.find((entry) => entry.agent === agent) ??
      (isAgentStatusHooksEnabledForAgent(settings, agent) ? lastHookOutcome(agent) : undefined)
    return { agent, present: status ? hasAgentHooksOnDisk(status) : null }
  })
}

/** A main switch off that left hooks behind goes back on with only those agents; false once a newer choice replaced it. */
export async function putBackFailedSwitchOff(
  store: HookStore,
  off: ReturnType<HookStore['getSettings']>,
  notice: AgentHookNotice
): Promise<boolean> {
  if (notice.kind !== 'settled' || notice.enabled || !notice.failed.length) {
    return true
  }
  const failed = notice.failed.map(({ agent }) => agent)
  const rows = await readAgentHookRows(store, failed)
  const selectedHookIds = rows.flatMap(({ agent, present }) => (present ? agent : []))
  let replaced = false
  const putBack = store.updateSettingsAndFlush?.(
    {},
    {
      notifyListeners: true,
      shouldUpdate: (current) => {
        // Every hook choice saves its own record, even one that repeats the last.
        replaced =
          current.agentStatusHooksEnabled || current.agentHookAdmission !== off.agentHookAdmission
        return !replaced && selectedHookIds.length > 0
      },
      deriveUpdates: () => ({
        agentStatusHooksEnabled: true,
        agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds }
      })
    }
  )
  await putBack?.catch((error: unknown) =>
    console.warn('[agent-hooks] failed to turn the switch back on:', error)
  )
  return !replaced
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
