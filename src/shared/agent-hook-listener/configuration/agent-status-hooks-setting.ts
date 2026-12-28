import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  parseAgentHookAdmission
} from './agent-hook-consent'
import type { AgentHookInstallStatus } from './agent-hook-types'
import type { AgentHookEdit } from './agent-hook-notice'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import {
  haveSameDisabledTuiAgents,
  isTuiAgentEnabled
} from '../../agent-launch/catalog/tui-agent-selection'

export type AgentStatusHooksSettings =
  | Partial<
      Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents' | 'agentHookAdmission'>
    >
  | null
  | undefined

// Why shared: the CLI compiles shared/ itself, so its per-launch Codex preflight needs no out/main entry.
export function isAgentStatusHooksEnabled(
  settings: Partial<Pick<GlobalSettings, 'agentStatusHooksEnabled'>> | null | undefined
): boolean {
  return settings?.agentStatusHooksEnabled !== false
}

// Why: turning an agent off removes its hooks, so any install that reads only the global switch writes them back.
export function isAgentStatusHooksEnabledForAgent(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent
): boolean {
  const target = normalizeAgentHookWriteTarget(agent)
  if (
    !isTuiAgentEnabled(agent, settings?.disabledTuiAgents) ||
    (target && target !== agent && !isTuiAgentEnabled(target, settings?.disabledTuiAgents))
  ) {
    return false
  }
  const admission = readAgentHookAdmission(settings)
  if (!admission) {
    return isAgentStatusHooksEnabled(settings)
  }
  // Hermes also uses its plugin for Chat session identity.
  const record = settings?.agentHookAdmission
  const automatic = agent === 'hermes' && record?.version === 3 && record.autoOff === true
  return (
    admission.phase !== 'waiting' &&
    (isAgentStatusHooksEnabled(settings) || automatic) &&
    (!admission.selectedHookIds || (target !== null && admission.selectedHookIds.includes(target)))
  )
}

export function hasAgentHooksOnDisk(status: AgentHookInstallStatus): boolean {
  return status.state === 'installed' || (status.hasManagedEntries ?? status.managedHooksPresent)
}

/** Whether the saved settings still ask for this edit. */
export function isAgentHookEditWanted(
  settings: AgentStatusHooksSettings,
  agent: TuiAgent,
  { enabled }: Pick<AgentHookEdit, 'enabled'>
): boolean {
  return isAgentStatusHooksEnabledForAgent(settings, agent) === enabled
}

/** What a user's edit failed to do; a choice saved since then supersedes its result. */
export function failedAgentHooks(
  settings: AgentStatusHooksSettings,
  statuses: readonly AgentHookInstallStatus[],
  edit: Pick<AgentHookEdit, 'enabled'>
): AgentHookInstallStatus[] {
  return statuses.filter(
    (status) =>
      isAgentHookEditWanted(settings, status.agent, edit) &&
      (status.state === 'error' || hasAgentHooksOnDisk(status) !== edit.enabled)
  )
}

// Settings edits may require cleanup. Enabling only grants permission for the next launch.
export function needsFullHookReconcile(
  before: NonNullable<AgentStatusHooksSettings>,
  after: NonNullable<AgentStatusHooksSettings>,
  edit: NonNullable<AgentStatusHooksSettings>
): boolean {
  return (
    edit.agentStatusHooksEnabled === true ||
    (edit.agentStatusHooksEnabled === false && before.agentStatusHooksEnabled !== false) ||
    ('disabledTuiAgents' in edit &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, after.disabledTuiAgents))
  )
}

// A master command owns the whole selection, even when it repeats the current value.
export function agentHookMasterPatch(
  record: unknown,
  enabled: boolean
): Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'agentHookAdmission'> {
  const admission = parseAgentHookAdmission(record)
  if (!admission) {
    return { agentStatusHooksEnabled: enabled }
  }
  return {
    agentStatusHooksEnabled: enabled,
    agentHookAdmission: {
      version: 3,
      ...(admission.origin && { origin: admission.origin }),
      ...(admission.notifiedHookIds && { notifiedHookIds: admission.notifiedHookIds }),
      phase: enabled && admission.phase === 'awaiting_launch' ? 'awaiting_launch' : 'settled'
    }
  }
}
