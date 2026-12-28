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
  agentHookRemovalPendingListPatch,
  agentHookRemovalPendingPatch,
  isAgentHookEditWanted,
  needsFullHookReconcile,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  nativeChatPreferenceFor,
  type NativeChatDefaultSettings
} from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { REGISTERED_STRUCTURED_AGENTS } from '../../agent-launch/agent-launch-support-place'
import type { Store } from '../../persistence/loading-store/store'
import { isWslHostOrcadProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { hermesLaunchNeedsPlugin } from '../../hermes/hermes-arguments-profile'
import {
  applyAgentStatusHooksEnabled,
  clearAgentHookRemovalPending,
  installManagedAgentHooks,
  removeManagedAgentHooks,
  type PendingRemovalStore
} from './managed-agent-hook-controls'
import { isHookStartupQuitting } from './agent-hook-birth-proof'
import { errorStatus } from './managed-agent-hook-status-report'
import { recordManagedHookInstallFailure } from './install-telemetry'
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
    return unchanged
  }
  const { agentHookAdmission, agentStatusHooksEnabled } = before
  if (typeof edit.agentStatusHooksEnabled === 'boolean') {
    const masterPatch = agentHookMasterPatch(admission, edit.agentStatusHooksEnabled)
    const after = { ...before, ...edit, ...masterPatch }
    const pendingPatch = agentHookRemovalPendingPatch(before, after, edit)
    return { patch: { ...masterPatch, ...pendingPatch }, targets: [] }
  }
  const enabled = agentStatusHooksEnabled !== false && admission.phase !== 'waiting'
  if (
    !row &&
    (admission.phase === 'waiting' ||
      (!enabled && !(agentHookAdmission?.version === 3 && agentHookAdmission.autoOff === true)) ||
      !('nativeChatProviders' in edit || 'agentDefaultSurface' in edit))
  ) {
    const pendingPatch =
      'disabledTuiAgents' in edit
        ? agentHookRemovalPendingPatch(before, { ...before, ...edit }, edit)
        : {}
    return { patch: pendingPatch, targets: [] }
  }

  // Temporary agent disablement affects installation, not the saved selection.
  const selected = selectedAgentHookTargets(before)
  const { agentDefaultSurface, nativeChatProviders } = before
  const after = { agentDefaultSurface, nativeChatProviders, ...edit }
  const targets = row
    ? row.agents
    : AGENT_HOOK_WRITE_TARGETS.filter(
        (agent) =>
          REGISTERED_STRUCTURED_AGENTS.includes(agent) &&
          nativeChatPreferenceFor(before, agent) &&
          !nativeChatPreferenceFor(after, agent)
      )
  const remove = row?.enabled === false
  if (!targets.length) {
    const pendingPatch =
      'disabledTuiAgents' in edit
        ? agentHookRemovalPendingPatch(before, { ...before, ...edit }, edit)
        : {}
    return { patch: pendingPatch, targets: [] }
  }
  const hookTargets = targets.filter(isAgentHookTarget)
  const pendingPatch = agentHookRemovalPendingListPatch(
    before.agentHookRemovalPending,
    remove ? hookTargets : [],
    remove ? [] : hookTargets
  )
  if (remove && !targets.some((agent) => selected.includes(agent))) {
    // Hooks can outlive the saved choice, so off always removes them.
    const patch = enabled || selected.length ? {} : agentHookMasterPatch(admission, false)
    return { patch: { ...patch, ...pendingPatch }, targets, remove }
  }
  // Already selected: nothing to save, but the install still repairs hooks missing on disk.
  if (!remove && (row || enabled) && targets.every((agent) => selected.includes(agent))) {
    return { patch: pendingPatch, targets }
  }
  const selectedHookIds = remove
    ? selected.filter((agent) => !targets.includes(agent))
    : [...new Set([...selected, ...targets])]
  const phase =
    admission.phase === 'awaiting_launch' && selectedHookIds.length ? 'awaiting_launch' : 'settled'
  return {
    patch: {
      agentStatusHooksEnabled: enabled || !remove,
      agentHookAdmission: { version: 3, phase, selectedHookIds },
      ...pendingPatch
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

type HookStore = Partial<Pick<Store, 'updateSettingsAndFlush'>> &
  Pick<PendingRemovalStore, 'updateSettings'> & {
    getSettings: () => NonNullable<AgentStatusHooksSettings> & NativeChatDefaultSettings
    isWritesFrozen?: () => boolean
  }

export function prepareAgentHookEdit(
  store: HookStore,
  edit: Partial<GlobalSettings>,
  row?: RowCommand
) {
  const explicitEnable = row
    ? row.enabled && row.origin !== 'surface'
    : edit.agentStatusHooksEnabled === true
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
    previous: GlobalSettings,
    result: GlobalSettings,
    source: 'runtime' | 'desktop',
    agents: AgentHookWriteTarget[],
    full: boolean
  ) {
    if (change.remove) {
      return agents.length
        ? removeManagedAgentHooks({
            agents,
            launchSettings: result,
            keepSharedEntries: isWslHostOrcadProcessAsync,
            shouldContinue: (agent) =>
              !isAgentStatusHooksEnabledForAgent(store.getSettings(), agent),
            onRemoved: (cleared) => clearAgentHookRemovalPending(store, cleared)
          })
        : []
    }
    const options = {
      shouldHydrateShellPath: getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (agent: AgentHookWriteTarget) =>
        !isHookStartupQuitting(store) &&
        isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    }
    if (full) {
      return applyAgentStatusHooksEnabled(result.agentStatusHooksEnabled, result, {
        ...options,
        shouldContinueRemoval: (agent) =>
          !isAgentStatusHooksEnabledForAgent(store.getSettings(), agent),
        onRemoved: (cleared) => clearAgentHookRemovalPending(store, cleared),
        ...(source === 'runtime'
          ? { keepSharedEntries: isWslHostOrcadProcessAsync }
          : { userInitiated: explicitEnable })
      })
    }
    if (hermesLaunchNeedsPlugin(previous, result) && !agents.includes('hermes')) {
      agents.push('hermes')
    }
    return agents.length
      ? installManagedAgentHooks(result, {
          ...options,
          agents,
          userInitiated: explicitEnable,
          // Rows list detected agents, which can live in folders the installer does not search.
          skipCliCheck: row !== undefined && (row.origin ?? 'row') === 'row'
        })
      : []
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
      const agents = change.remove ? change.targets.filter(isAgentHookTarget) : [...change.targets]
      const full =
        !change.remove &&
        (edit.agentStatusHooksEnabled === false || needsFullHookReconcile(previous, result, edit))
      const hookResult = dispatch(previous, result, source, agents, full).catch(
        (error: unknown) => {
          console.warn('[settings] failed to reconcile managed agent hooks:', error)
          const targets = full ? fullHookTargets(result) : agents
          return targets.map((agent) => errorStatus(agent, error))
        }
      )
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
  const prepared = prepareAgentHookEdit(store, edit, row)
  const result = await store.updateSettingsAndFlush(edit, {
    notifyListeners: true,
    deriveUpdates: prepared.deriveUpdates,
    // An agent switch that changes no saved choice still repairs its hooks, without a write.
    shouldUpdate: (current) => !row || Object.keys(prepared.deriveUpdates(current)).length > 0
  })
  return prepared.finish(result, 'runtime')
}
