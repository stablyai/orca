import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  isAgentStatusHooksEnabledForAgent,
  needsFullHookReconcile,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  editsAgentHooks,
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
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
export { loadAgentHookEdit } from '../../../agent-hooks/installation/agent-hook-birth-proof'
export { trackAgentHookMasterSettingUpdate as trackHookSetting } from '../../../telemetry/agent-hook-controls-telemetry'

export function needsHookCommit(
  store: SettingsStore,
  updates: RuntimeClientSettingsUpdate
): boolean {
  if (!editsAgentHooks(updates)) {
    return false
  }
  // Stores without a flush API can still change availability on older profiles.
  return (
    !!store.updateSettingsAndFlush ||
    typeof updates.agentStatusHooksEnabled === 'boolean' ||
    store.getSettings().agentHookAdmission?.version === 3
  )
}

export async function runManagedHookReconcile(args: {
  store: HookStore | null
  isCurrent: () => boolean
}): Promise<void> {
  const { store, isCurrent } = args
  const { applyAgentStatusHooksEnabled } =
    await import('../../../agent-hooks/installation/managed-agent-hook-controls')
  const settings = store?.getSettings?.()
  if (!isCurrent() || !settings) {
    return
  }
  await applyAgentStatusHooksEnabled(settings.agentStatusHooksEnabled !== false, settings, {
    // COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop with the bridge.
    keepSharedEntries: isWslHostOrcadProcess(),
    shouldContinue: (agent) => isAgentStatusHooksEnabledForAgent(store?.getSettings?.(), agent)
  })
}

export function reconcileAgentView(
  before: HookReconcileSettings & AgentViewSettings,
  after: HookReconcileSettings & AgentViewSettings,
  updates: RuntimeClientSettingsUpdate,
  store?: { getSettings?: () => AgentViewSettings; isWritesFrozen?: () => boolean } | null,
  birthProof = pendingAgentHookBirthProof()
): Promise<void> {
  if (!birthProof) {
    return getClaudeAgentViewService().reconcile(after)
  }
  const relevant =
    settingsUpdateHookReconcile(before, after, updates) ||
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

/** Admitted profiles already queue removals with the settings commit. */
export function settingsUpdateHookReconcile(
  before: HookReconcileSettings,
  after: HookReconcileSettings,
  updates: RuntimeClientSettingsUpdate
): boolean {
  return (
    !(before.agentHookAdmission?.version === 3 && editsAgentHooks(updates)) &&
    needsFullHookReconcile(before, after, updates)
  )
}
