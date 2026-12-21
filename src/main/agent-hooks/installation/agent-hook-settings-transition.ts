import {
  AGENT_HOOK_WRITE_TARGETS,
  readAgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentHookTarget,
  type AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  agentHookMasterPatch,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { nativeChatPreferenceFor } from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { normalizeNativeChatProviderChoices } from '../../../shared/native-chat/settings/native-chat-providers'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { REGISTERED_STRUCTURED_AGENTS } from '../../agent-launch/agent-launch-support-place'
import type { Store } from '../../persistence/loading-store/store'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { isHookStartupQuitting } from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'

export type AgentHookEditResult = {
  targets: AgentHookWriteTarget[]
  statuses: AgentHookInstallStatus[]
}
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
  if (typeof edit.agentStatusHooksEnabled === 'boolean') {
    return { patch: agentHookMasterPatch(admission, edit.agentStatusHooksEnabled), targets: [] }
  }
  const enabled = before.agentStatusHooksEnabled !== false && admission.phase !== 'waiting'
  if (
    !row &&
    (!('agentDefaultSurface' in edit || 'nativeChatProviders' in edit) ||
      admission.phase === 'waiting' ||
      (enabled && !admission.selectedHookIds))
  ) {
    return unchanged
  }

  const selected = new Set(enabled ? (admission.selectedHookIds ?? AGENT_HOOK_WRITE_TARGETS) : [])
  let targets: AgentHookWriteTarget[]
  if (row) {
    if (row.enabled && selected.has(row.agent)) {
      return { patch: {}, targets: [row.agent] }
    }
    if (!row.enabled && !selected.has(row.agent)) {
      return enabled ? unchanged : { patch: agentHookMasterPatch(admission, false), targets: [] }
    }
    targets = [row.agent]
    if (!row.enabled) {
      selected.delete(row.agent)
    }
  } else {
    const after = {
      agentDefaultSurface:
        'agentDefaultSurface' in edit ? edit.agentDefaultSurface : before.agentDefaultSurface,
      nativeChatProviders:
        'nativeChatProviders' in edit
          ? normalizeNativeChatProviderChoices(edit.nativeChatProviders)
          : before.nativeChatProviders
    }
    targets = AGENT_HOOK_WRITE_TARGETS.filter(
      (agent) =>
        !selected.has(agent) &&
        REGISTERED_STRUCTURED_AGENTS.includes(agent) &&
        nativeChatPreferenceFor(before, agent) &&
        !nativeChatPreferenceFor(after, agent)
    )
    if (!targets.length) {
      return unchanged
    }
  }
  const remove = row?.enabled === false
  if (!remove) {
    for (const agent of targets) {
      selected.add(agent)
    }
  }
  const phase =
    admission.phase === 'awaiting_launch' && selected.size ? 'awaiting_launch' : 'settled'
  return {
    patch: {
      agentStatusHooksEnabled: true,
      agentHookAdmission: {
        version: 3,
        phase,
        selectedHookIds: [...selected]
      }
    },
    targets,
    remove
  }
}

type HookStore = Partial<Pick<Store, 'updateSettingsAndFlush'>> & {
  getSettings: () => Partial<
    Pick<GlobalSettings, 'agentHookAdmission' | 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
  >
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
  async function dispatch(result: GlobalSettings) {
    const agents = change.targets.filter(isAgentHookTarget)
    if (!agents.length) {
      return []
    }
    const { installManagedAgentHooks, removeManagedAgentHooks } =
      await import('./managed-agent-hook-controls')
    if (change.remove) {
      if (isWslHostOrcadProcess()) {
        return []
      }
      return removeManagedAgentHooks({ agents, launchSettings: result })
    }
    return installManagedAgentHooks(result, {
      agents,
      userInitiated: true,
      shouldHydrateShellPath: getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (agent) =>
        !isHookStartupQuitting(store) &&
        isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    })
  }
  return {
    deriveUpdates,
    async finish(result: GlobalSettings) {
      return {
        before: before ?? result,
        result,
        hookResult: { targets: change.targets, statuses: await dispatch(result) }
      }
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
  return prepared.finish(result)
}
