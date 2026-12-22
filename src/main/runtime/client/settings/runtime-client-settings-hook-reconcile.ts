import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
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
import { recordManagedHookInstallFailure } from '../../../agent-hooks/installation/install-telemetry'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import {
  claimHeldHermesRepair,
  hermesLaunchNeedsPlugin,
  releaseHeldHermesRepair
} from '../../../hermes/hermes-arguments-profile'
import {
  claimHeldFreehandRepair,
  freehandLaunchNeedsHooks,
  releaseHeldFreehandRepair
} from '../../../freehand/hook-settings'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]
type HookStore = {
  getSettings?: () => HookReconcileSettings & AgentViewSettings
  isWritesFrozen?: () => boolean
}

export type TargetedHookAgent = 'hermes' | 'freehand'
export type ManagedHookReconcileRequest = {
  targetedAgents?: readonly TargetedHookAgent[]
  heldProof?: Promise<void> | null
}

export const pendingBirthProof = pendingAgentHookBirthProof

export function targetedLaunchHookAgents(
  before: HookReconcileSettings,
  after: HookReconcileSettings
): TargetedHookAgent[] {
  const agents: TargetedHookAgent[] = []
  if (hermesLaunchNeedsPlugin(before, after)) {
    agents.push('hermes')
  }
  if (freehandLaunchNeedsHooks(before, after)) {
    agents.push('freehand')
  }
  return agents
}

export type SettingsStore = Pick<
  RuntimeStore,
  | 'getSettings'
  | 'updateSettings'
  | 'updateSettingsAndFlush'
  | 'runDurableMutation'
  | 'isWritesFrozen'
>
export { loadAgentHookEdit } from '../../../agent-hooks/installation/agent-hook-birth-proof'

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
  targetedAgents?: readonly TargetedHookAgent[]
  heldProof: Promise<void> | null
  isCurrent: () => boolean
}): Promise<void> {
  const { owner, store, targetedAgents, heldProof, isCurrent } = args
  const settings = store?.getSettings?.()
  if (!isCurrent() || !settings) {
    return
  }
  const enabled = settings.agentStatusHooksEnabled !== false
  const cleanupOnly = Boolean(heldProof && isHookStartupQuitting(store ?? undefined))
  const claimOwner = store ?? owner
  let activeTargets: TargetedHookAgent[] | undefined = targetedAgents?.length
    ? [...targetedAgents]
    : undefined
  if (heldProof && activeTargets) {
    if (enabled && cleanupOnly) {
      return
    }
    activeTargets = activeTargets.filter((agent) =>
      agent === 'hermes'
        ? claimHeldHermesRepair(heldProof, claimOwner, settings)
        : claimHeldFreehandRepair(heldProof, claimOwner, settings)
    )
    if (activeTargets.length === 0) {
      return
    }
  }
  const { applyAgentStatusHooksEnabled } =
    await import('../../../agent-hooks/installation/managed-agent-hook-controls')
  const statuses = await applyAgentStatusHooksEnabled(enabled, settings, {
    cleanupOnly,
    agents: activeTargets,
    // R42, COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop at D4.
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
  if (heldProof && activeTargets) {
    if (activeTargets.includes('hermes')) {
      releaseHeldHermesRepair(heldProof, claimOwner, statuses)
    }
    if (activeTargets.includes('freehand')) {
      releaseHeldFreehandRepair(heldProof, claimOwner, statuses)
    }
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

/** Which managed hooks a settings.update must reinstall: all, targeted profile agents, or none. */
export function settingsUpdateHookReconcile(
  before: HookReconcileSettings,
  after: HookReconcileSettings,
  updates: RuntimeClientSettingsUpdate
): 'all' | TargetedHookAgent[] | null {
  if (before.agentHookAdmission?.version === 3 && editsAgentHooks(updates)) {
    return null
  }
  if (needsFullHookReconcile(before, after, updates)) {
    return 'all'
  }
  const targeted = targetedLaunchHookAgents(before, after)
  return targeted.length > 0 ? targeted : null
}
