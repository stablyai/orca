import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { recordManagedHookInstallFailure } from '../../../agent-hooks/installation/install-telemetry'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>

/** Which managed hooks a settings.update must reinstall: all of them, Hermes only, or none. */
export function settingsUpdateHookReconcile(
  before: HookReconcileSettings,
  after: HookReconcileSettings,
  updates: RuntimeClientSettingsUpdate
): 'all' | 'hermes' | null {
  if (
    // An explicit enable while already enabled is a repair request (`orca agent hooks on`), so a wiped hook config reinstalls.
    updates.agentStatusHooksEnabled === true ||
    (typeof updates.agentStatusHooksEnabled === 'boolean' &&
      (before.agentStatusHooksEnabled !== false) !== updates.agentStatusHooksEnabled) ||
    (updates.disabledTuiAgents !== undefined &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, after.disabledTuiAgents))
  ) {
    return 'all'
  }
  // Older clients still save Arguments here.
  return hermesLaunchNeedsPlugin(before, after) ? 'hermes' : null
}

export async function runManagedAgentHookReconcile(
  getSettings: () => ReturnType<RuntimeStore['getSettings']> | undefined,
  options: { hermesOnly?: boolean } = {}
): Promise<void> {
  const settings = getSettings()
  if (!settings) {
    return
  }
  const { applyAgentStatusHooksEnabled } =
    await import('../../../agent-hooks/installation/managed-agent-hook-controls')
  await applyAgentStatusHooksEnabled(settings.agentStatusHooksEnabled !== false, settings, {
    agents: options.hermesOnly ? ['hermes'] : undefined,
    // R42, COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop at D4.
    keepSharedEntries: isWslHostOrcadProcess(),
    shouldHydrateShellPath: getAppEnvironment().isPackaged(),
    onInstallError: recordManagedHookInstallFailure,
    shouldContinue: (agent) => {
      const current = getSettings()
      return current !== undefined && isAgentStatusHooksEnabledForAgent(current, agent)
    }
  })
}
