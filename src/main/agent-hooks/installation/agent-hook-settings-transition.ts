import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookEdit } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  AGENT_HOOK_TARGETS,
  isAgentHookTarget,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  type AgentStatusHooksSettings,
  agentHookMasterPatch,
  isAgentHookEditWanted,
  needsFullHookReconcile,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { isWslHostOrcadProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  applyAgentStatusHooksEnabled,
  removeManagedAgentHooks,
  serializeManagedAgentHookWork
} from './managed-agent-hook-controls'
import { pendingLoginShellAgentHomes } from './agent-home-login-shell'
import { recordHookRemoval } from './agent-hook-launch-state'
import { grokHookService } from '../../grok/hook-service'
import { errorStatus } from './managed-agent-hook-status-report'
import { trackAgentHookRowSettingChange } from '../../telemetry/agent-hook-controls-telemetry'

export type AgentHookEditResult = Promise<AgentHookInstallStatus[]>
type RowCommand = Omit<AgentHookEdit, 'agents'> & { agents: AgentHookWriteTarget[] }
type HookChange = {
  patch: Partial<GlobalSettings>
  targets: AgentHookWriteTarget[]
  remove?: boolean
}

function selectedAgentHookTargets(
  settings: Pick<GlobalSettings, 'agentHookAdmission' | 'agentStatusHooksEnabled'>
): readonly AgentHookWriteTarget[] {
  const admission = readAgentHookAdmission(settings)
  if (!admission) {
    return []
  }
  if (settings.agentStatusHooksEnabled !== false && admission.phase !== 'waiting') {
    return admission.selectedHookIds ?? AGENT_HOOK_WRITE_TARGETS
  }
  const { agentHookAdmission, agentStatusHooksEnabled } = settings
  return AGENT_HOOK_WRITE_TARGETS.filter((agent) =>
    isAgentStatusHooksEnabledForAgent({ agentHookAdmission, agentStatusHooksEnabled }, agent)
  )
}

export function agentHookTransition(
  before: GlobalSettings,
  edit: Partial<GlobalSettings>,
  row?: RowCommand
): HookChange {
  const admission = readAgentHookAdmission(before)
  const unchanged = { patch: {}, targets: [] }
  if (!admission) {
    return row?.retry === 'saved' && !row.enabled
      ? { patch: {}, targets: row.agents, remove: true }
      : unchanged
  }
  const { agentStatusHooksEnabled } = before
  if (typeof edit.agentStatusHooksEnabled === 'boolean') {
    const patch = agentHookMasterPatch(admission, edit.agentStatusHooksEnabled)
    return { patch, targets: [] }
  }
  const enabled = agentStatusHooksEnabled !== false && admission.phase !== 'waiting'
  if (!row || admission.phase === 'waiting') {
    return unchanged
  }
  const selected = selectedAgentHookTargets(before)
  const targets = row.agents
  const remove = !row.enabled
  if (!targets.length) {
    return unchanged
  }
  if (remove && !targets.some((agent) => selected.includes(agent))) {
    // Hooks can outlive the saved choice, so off always removes them.
    const patch = enabled || selected.length ? {} : agentHookMasterPatch(admission, false)
    return { patch, targets, remove }
  }
  if (!remove && targets.every((agent) => selected.includes(agent))) {
    return { patch: {}, targets }
  }
  const selectedHookIds = remove
    ? selected.filter((agent) => !targets.includes(agent))
    : [...new Set([...selected, ...targets])]
  const phase =
    admission.phase === 'awaiting_launch' && selectedHookIds.length ? 'awaiting_launch' : 'settled'
  return {
    patch: {
      agentStatusHooksEnabled: enabled || !remove,
      agentHookAdmission: { ...admission, phase, selectedHookIds }
    },
    targets,
    remove
  }
}

function fullHookTargets(settings: GlobalSettings): readonly AgentHookTarget[] {
  const admission = settings.agentHookAdmission
  if (
    admission?.version !== 3 ||
    (!settings.agentStatusHooksEnabled && !admission.autoOff && admission.phase !== 'waiting')
  ) {
    return AGENT_HOOK_TARGETS
  }
  return AGENT_HOOK_TARGETS.filter(
    (agent) =>
      settings.disabledTuiAgents?.includes(agent) ||
      isAgentStatusHooksEnabledForAgent(settings, agent)
  )
}

type HookStore = Partial<Pick<Store, 'updateSettingsAndFlush'>> & {
  getSettings: () => NonNullable<AgentStatusHooksSettings>
  isWritesFrozen?: () => boolean
}

export function prepareAgentHookEdit(edit: Partial<GlobalSettings>, row?: RowCommand) {
  let before: GlobalSettings | undefined
  let change: HookChange = { patch: {}, targets: [] }
  function deriveUpdates(current: GlobalSettings) {
    before = current
    // Try again reads the choice as it lands, so it never reverses one changed meanwhile.
    const agents = (row?.agents ?? []).filter((agent) =>
      row?.retry === 'saved'
        ? isAgentHookEditWanted(current, agent, row)
        : !row?.retry || current.agentStatusHooksEnabled !== false
    )
    change = agentHookTransition(current, edit, row && { ...row, agents })
    if (row?.retry === 'saved') {
      change.patch = {}
    }
    return change.patch
  }
  async function dispatch(
    result: GlobalSettings,
    source: 'runtime' | 'desktop',
    agents: AgentHookWriteTarget[],
    full: boolean
  ) {
    if (change.remove) {
      // Plugins have no file remover to invalidate launches still in preflight.
      const plugins = agents.filter((agent) => !isAgentHookTarget(agent))
      if (plugins.length) {
        recordHookRemoval(plugins, Promise.resolve())
      }
      const managed = agents.filter(isAgentHookTarget)
      return managed.length
        ? removeManagedAgentHooks({
            agents: managed,
            launchSettings: result,
            keepSharedEntries: isWslHostOrcadProcessAsync
          })
        : []
    }
    const enableGrok = row
      ? row.enabled && agents.includes('grok')
      : edit.agentStatusHooksEnabled === true
    const rememberGrok =
      enableGrok && isAgentStatusHooksEnabledForAgent(result, 'grok')
        ? serializeManagedAgentHookWork(async () => {
            await pendingLoginShellAgentHomes()
            await grokHookService.rememberExplicitEnable()
          }, ['grok']).catch((error: unknown) => errorStatus('grok', error))
        : undefined
    // A later enable permits a new launch. It cannot cancel a removal already committed.
    const cleanup = full
      ? applyAgentStatusHooksEnabled(result.agentStatusHooksEnabled, result, {
          keepSharedEntries: source === 'runtime' ? isWslHostOrcadProcessAsync : undefined
        })
      : []
    const failure = await rememberGrok
    return failure ? [failure, ...(await cleanup)] : await cleanup
  }
  return {
    deriveUpdates,
    finish(result: GlobalSettings, source: 'runtime' | 'desktop' = 'desktop') {
      const previous = before ?? result
      if (row && (row.origin ?? 'row') === 'row' && Object.keys(change.patch).length > 0) {
        const beforeSelected = selectedAgentHookTargets(previous)
        const afterSelected = selectedAgentHookTargets(result)
        for (const agent of new Set(change.targets)) {
          const isSelected = afterSelected.includes(agent)
          if (beforeSelected.includes(agent) !== isSelected) {
            trackAgentHookRowSettingChange(agent, isSelected)
          }
        }
      }
      // Queue in commit order, before Agent View or any other side effect can yield.
      const agents = change.targets
      const full =
        !change.remove &&
        (edit.agentStatusHooksEnabled === false || needsFullHookReconcile(previous, result, edit))
      const hookResult = dispatch(result, source, agents, full).catch((error: unknown) => {
        console.warn('[settings] failed to reconcile managed agent hooks:', error)
        const targets = full ? fullHookTargets(result) : agents
        return targets.map((agent) => errorStatus(agent, error))
      })
      return { before: previous, result, hookResult }
    }
  }
}

export async function saveAgentHookEdit(
  store: HookStore,
  edit: Partial<GlobalSettings>,
  row?: RowCommand
) {
  if (!store.updateSettingsAndFlush) {
    throw new Error('runtime_unavailable')
  }
  const prepared = prepareAgentHookEdit(edit, row)
  const result = await store.updateSettingsAndFlush(edit, {
    notifyListeners: true,
    deriveUpdates: prepared.deriveUpdates,
    // Off still removes any entries left on disk when the choice was already saved.
    shouldUpdate: (current) => !row || Object.keys(prepared.deriveUpdates(current)).length > 0
  })
  return prepared.finish(result, 'runtime')
}
