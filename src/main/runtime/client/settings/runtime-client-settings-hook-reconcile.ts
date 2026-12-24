import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  isAgentStatusHooksEnabledForAgent,
  needsFullHookReconcile,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  editsAgentHooks,
  isHookStartupQuitting,
  loadAgentHookEdit,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import {
  agentHookRpcSettingSource,
  trackAgentHookMasterSettingUpdate
} from '../../../telemetry/agent-hook-controls-telemetry'
import { recordManagedHookInstallFailure } from '../../../agent-hooks/installation/install-telemetry'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  claimHeldHermesRepair,
  hermesLaunchNeedsPlugin,
  releaseHeldHermesRepair
} from '../../../hermes/hermes-arguments-profile'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]
type HookStore = {
  getSettings?: () => HookReconcileSettings & AgentViewSettings
  isWritesFrozen?: () => boolean
}

export const pendingBirthProof = pendingAgentHookBirthProof

export type SettingsStore = Pick<
  RuntimeStore,
  | 'getSettings'
  | 'updateSettings'
  | 'updateSettingsAndFlush'
  | 'runDurableMutation'
  | 'isWritesFrozen'
>
export { loadAgentHookEdit }

type RuntimeStoreSettings = ReturnType<NonNullable<SettingsStore['getSettings']>>

export async function commitSettingsWithHookTelemetry(
  store: SettingsStore,
  hooks: Awaited<ReturnType<typeof loadAgentHookEdit>>,
  beforeSettings: RuntimeStoreSettings,
  patch: Partial<GlobalSettings>,
  updates: RuntimeClientSettingsUpdate
): Promise<RuntimeStoreSettings> {
  if (!store.getSettings || !store.updateSettings) {
    throw new Error('runtime_unavailable')
  }
  const source = agentHookRpcSettingSource()
  if (hooks) {
    const saved = await hooks.saveAgentHookEdit(store, patch)
    trackAgentHookMasterSettingUpdate(saved.before, saved.result, updates, source)
    if (!isModeOnlyHookEdit(updates)) {
      await saved.hookResult
    }
    return saved.before
  }
  store.updateSettings(patch, { notifyListeners: true })
  trackAgentHookMasterSettingUpdate(beforeSettings, store.getSettings(), updates, source)
  return beforeSettings
}

export function isModeOnlyHookEdit(updates: RuntimeClientSettingsUpdate): boolean {
  return (
    typeof updates.agentStatusHooksEnabled !== 'boolean' &&
    updates.disabledTuiAgents === undefined &&
    ('agentDefaultSurface' in updates || 'nativeChatProviders' in updates)
  )
}

export async function runManagedHookReconcile(args: {
  owner: object
  store: HookStore | null
  hermesOnly: boolean
  heldProof: Promise<void> | null
  isCurrent: () => boolean
}): Promise<void> {
  const { owner, store, hermesOnly, heldProof, isCurrent } = args
  const settings = store?.getSettings?.()
  if (!isCurrent() || !settings) {
    return
  }
  const enabled = settings.agentStatusHooksEnabled !== false
  const cleanupOnly = Boolean(heldProof && isHookStartupQuitting(store ?? undefined))
  const claimOwner = store ?? owner
  if (
    heldProof &&
    hermesOnly &&
    ((enabled && cleanupOnly) || !claimHeldHermesRepair(heldProof, claimOwner, settings))
  ) {
    return
  }
  const { applyAgentStatusHooksEnabled } =
    await import('../../../agent-hooks/installation/managed-agent-hook-controls')
  const statuses = await applyAgentStatusHooksEnabled(enabled, settings, {
    cleanupOnly,
    agents: hermesOnly ? ['hermes'] : undefined,
    // COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop with the bridge.
    keepSharedEntries: isWslHostOrcadProcess(),
    shouldHydrateShellPath: getAppEnvironment().isPackaged(),
    onInstallError: recordManagedHookInstallFailure,
    shouldContinue: (agent) => {
      const current = store?.getSettings?.()
      return (
        current !== undefined &&
        ((!heldProof && settings.agentHookAdmission?.version !== 3) ||
          cleanupOnly ||
          !isHookStartupQuitting(store ?? undefined)) &&
        isAgentStatusHooksEnabledForAgent(current, agent)
      )
    }
  })
  if (heldProof && hermesOnly) {
    releaseHeldHermesRepair(heldProof, claimOwner, statuses)
  }
}

export function reconcileAgentView(
  before: HookReconcileSettings & AgentViewSettings,
  after: HookReconcileSettings & AgentViewSettings,
  updates: RuntimeClientSettingsUpdate,
  store?: { getSettings?: () => AgentViewSettings; isWritesFrozen?: () => boolean } | null,
  birthProof = pendingAgentHookBirthProof()
): Promise<void> {
  if (!birthProof) {
    const view = getClaudeAgentViewService().reconcile(after)
    return before.agentHookAdmission?.version === 3 && isModeOnlyHookEdit(updates)
      ? Promise.resolve()
      : view
  }
  const relevant =
    settingsUpdateHookReconcile(before, after, updates) === 'all' ||
    (updates.claudeSubagentNavigationEnabled !== undefined &&
      before.claudeSubagentNavigationEnabled !== after.claudeSubagentNavigationEnabled) ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      after.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  return relevant
    ? birthProof.then(() => {
        const latest = store?.getSettings?.() ?? after
        if (
          isHookStartupQuitting(store ?? undefined) &&
          latest.claudeSubagentNavigationEnabled !== false &&
          isAgentStatusHooksEnabledForAgent(latest, 'claude')
        ) {
          return
        }
        return getClaudeAgentViewService().reconcile(latest)
      })
    : Promise.resolve()
}

/** Which managed hooks a settings.update must reinstall: all of them, Hermes only, or none. */
export function settingsUpdateHookReconcile(
  before: HookReconcileSettings,
  after: HookReconcileSettings,
  updates: RuntimeClientSettingsUpdate
): 'all' | 'hermes' | null {
  if (before.agentHookAdmission?.version === 3 && editsAgentHooks(updates)) {
    return null
  }
  if (needsFullHookReconcile(before, after, updates)) {
    return 'all'
  }
  // Older clients still save Arguments here.
  return hermesLaunchNeedsPlugin(before, after) ? 'hermes' : null
}
