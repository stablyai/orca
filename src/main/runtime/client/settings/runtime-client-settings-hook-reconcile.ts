import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from '../../../agent-hooks/installation/install-telemetry'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  claimHeldHermesRepair,
  hermesLaunchNeedsPlugin,
  releaseHeldHermesRepair
} from '../../../hermes/hermes-arguments-profile'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]
type HookStore = {
  getSettings?: () => HookReconcileSettings & AgentViewSettings
  isWritesFrozen?: () => boolean
}

export const pendingBirthProof = pendingAgentHookBirthProof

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
    // R42, COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop at D4.
    keepSharedEntries: isWslHostOrcadProcess(),
    shouldHydrateShellPath: getAppEnvironment().isPackaged(),
    onInstallError: recordManagedHookInstallFailure,
    shouldContinue: (agent) => {
      const current = store?.getSettings?.()
      return (
        current !== undefined &&
        (!heldProof || cleanupOnly || !isHookStartupQuitting(store ?? undefined)) &&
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
  store?: { getSettings?: () => AgentViewSettings; isWritesFrozen?: () => boolean } | null
): Promise<void> {
  const birthProof = pendingAgentHookBirthProof()
  if (!birthProof) {
    return getClaudeAgentViewService().reconcile(after)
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
