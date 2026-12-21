import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentHookTarget,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  type AgentStatusHooksSettings,
  agentHookMasterPatch,
  needsFullHookReconcile,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { nativeChatPreferenceFor } from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { REGISTERED_STRUCTURED_AGENTS } from '../../agent-launch/agent-launch-support-place'
import type { Store } from '../../persistence/loading-store/store'
import { isWslHostOrcadProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { hermesLaunchNeedsPlugin } from '../../hermes/hermes-arguments-profile'
import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  removeManagedAgentHooks
} from './managed-agent-hook-controls'
import { isHookStartupQuitting } from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'

export type AgentHookEditResult = Promise<AgentHookInstallStatus[]>
type RowCommand = { agent: AgentHookWriteTarget; enabled: boolean }
type HookChange = {
  patch: Partial<GlobalSettings>
  targets: AgentHookWriteTarget[]
  remove?: boolean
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
  const eligible = (settings: AgentStatusHooksSettings) =>
    AGENT_HOOK_WRITE_TARGETS.filter((agent) => isAgentStatusHooksEnabledForAgent(settings, agent))
  const { agentHookAdmission, agentStatusHooksEnabled } = before
  if (typeof edit.agentStatusHooksEnabled === 'boolean') {
    const patch = agentHookMasterPatch(admission, edit.agentStatusHooksEnabled)
    return agentStatusHooksEnabled === false && !edit.agentStatusHooksEnabled
      ? { patch, targets: eligible(before), remove: true }
      : { patch, targets: [] }
  }
  const enabled = agentStatusHooksEnabled !== false && admission.phase !== 'waiting'
  if (
    !row &&
    (admission.phase === 'waiting' ||
      (!enabled && !(agentHookAdmission?.version === 3 && agentHookAdmission.autoOff === true)) ||
      (enabled && !admission.selectedHookIds) ||
      !('nativeChatProviders' in edit || 'agentDefaultSurface' in edit))
  ) {
    return unchanged
  }

  // Temporary agent disablement affects installation, not the saved selection.
  const selected = enabled
    ? (admission.selectedHookIds ?? AGENT_HOOK_WRITE_TARGETS)
    : eligible({ agentHookAdmission, agentStatusHooksEnabled })
  const { agentDefaultSurface, nativeChatProviders } = before
  const after = { agentDefaultSurface, nativeChatProviders, ...edit }
  const targets = row
    ? [row.agent]
    : AGENT_HOOK_WRITE_TARGETS.filter(
        (agent) =>
          (!enabled || !selected.includes(agent)) &&
          REGISTERED_STRUCTURED_AGENTS.includes(agent) &&
          nativeChatPreferenceFor(before, agent) &&
          !nativeChatPreferenceFor(after, agent)
      )
  const remove = row?.enabled === false
  if (!targets.length) {
    return unchanged
  }
  if (row && selected.includes(row.agent) === row.enabled) {
    if (row.enabled) {
      return { patch: {}, targets }
    }
    return enabled || selected.length
      ? unchanged
      : { patch: agentHookMasterPatch(admission, false), targets: [] }
  }
  const selectedHookIds = remove
    ? selected.filter((agent) => agent !== row.agent)
    : [...new Set([...selected, ...targets])]
  const phase =
    admission.phase === 'awaiting_launch' && selectedHookIds.length ? 'awaiting_launch' : 'settled'
  return {
    patch: {
      agentStatusHooksEnabled: enabled || !remove,
      agentHookAdmission: { version: 3, phase, selectedHookIds }
    },
    targets,
    remove
  }
}

type HookStore = Partial<Pick<Store, 'updateSettingsAndFlush'>> & {
  getSettings: () => NonNullable<AgentStatusHooksSettings>
  isWritesFrozen?: () => boolean
}

export function prepareAgentHookEdit(
  store: HookStore,
  edit: Partial<GlobalSettings>,
  row?: RowCommand
) {
  let before: GlobalSettings | undefined
  let change: HookChange = { patch: {}, targets: [] }
  function deriveUpdates(current: GlobalSettings) {
    before = current
    change = agentHookTransition(current, edit, row)
    return change.patch
  }
  async function dispatch(
    previous: GlobalSettings,
    result: GlobalSettings,
    source: 'runtime' | 'desktop'
  ) {
    const agents = change.targets.filter(isAgentHookTarget)
    if (change.remove) {
      return agents.length
        ? removeManagedAgentHooks({
            agents,
            launchSettings: result,
            keepSharedEntries: isWslHostOrcadProcessAsync
          })
        : []
    }
    const options = {
      shouldHydrateShellPath: getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (agent: AgentHookTarget) =>
        !isHookStartupQuitting(store) &&
        isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    }
    if (needsFullHookReconcile(previous, result, edit)) {
      return applyAgentStatusHooksEnabled(result.agentStatusHooksEnabled, result, {
        ...options,
        ...(source === 'runtime'
          ? { keepSharedEntries: isWslHostOrcadProcessAsync }
          : { userInitiated: true })
      })
    }
    if (hermesLaunchNeedsPlugin(previous, result) && !agents.includes('hermes')) {
      agents.push('hermes')
    }
    return agents.length
      ? installManagedAgentHooks(result, { ...options, agents, userInitiated: true })
      : []
  }
  return {
    deriveUpdates,
    finish(result: GlobalSettings, source: 'runtime' | 'desktop' = 'desktop') {
      const previous = before ?? result
      // Queue in commit order, before Agent View or any other side effect can yield.
      const hookResult = dispatch(previous, result, source).catch((error: unknown) => {
        console.warn('[settings] failed to reconcile managed agent hooks:', error)
        return []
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
  const prepared = prepareAgentHookEdit(store, edit, row)
  const result = await store.updateSettingsAndFlush(edit, {
    notifyListeners: true,
    deriveUpdates: prepared.deriveUpdates
  })
  return prepared.finish(result, 'runtime')
}
