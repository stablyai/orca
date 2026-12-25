import { readFile } from 'node:fs/promises'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  isAgentStatusHooksEnabledForAgent,
  needsFullHookReconcile,
  type AgentStatusHooksSettings
} from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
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
  isWslHostOrcadProcess,
  isWslHostOrcadProcessAsync
} from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeClientSettingsController } from './runtime-client-settings'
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
}): Promise<AgentHookInstallStatus[]> {
  const { owner, store, hermesOnly, heldProof, isCurrent } = args
  const settings = store?.getSettings?.()
  if (!isCurrent() || !settings) {
    return []
  }
  const enabled = settings.agentStatusHooksEnabled !== false
  const cleanupOnly = Boolean(heldProof && isHookStartupQuitting(store ?? undefined))
  const claimOwner = store ?? owner
  if (
    heldProof &&
    hermesOnly &&
    ((enabled && cleanupOnly) || !claimHeldHermesRepair(heldProof, claimOwner, settings))
  ) {
    return []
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
  return statuses
}

const latestHookSwitch = new WeakMap<RuntimeClientSettingsController, RuntimeClientSettingsUpdate>()

/** Saves the edit; a switch-off still in force also names the agents whose hooks it could not remove. */
export async function updateNamingHooksLeft(
  controller: RuntimeClientSettingsController,
  updates: RuntimeClientSettingsUpdate
) {
  if (updates.agentStatusHooksEnabled !== undefined) {
    latestHookSwitch.set(controller, updates)
  }
  const statuses: AgentHookInstallStatus[] = []
  const settings = await controller.update(updates, statuses)
  const hooksLeftOnAgents =
    updates.agentStatusHooksEnabled === false ? await failedHookRemovals(statuses) : []
  const inForce =
    latestHookSwitch.get(controller) === updates &&
    controller.get().agentStatusHooksEnabled === false
  return { settings, ...(hooksLeftOnAgents.length && inForce ? { hooksLeftOnAgents } : {}) }
}

async function failedHookRemovals(statuses: readonly AgentHookInstallStatus[]) {
  const failed = statuses.filter((status) => status.state === 'error')
  // A WSL host keeps its shared hooks: these are then plain readings, not removals.
  if (!failed.length || (await isWslHostOrcadProcessAsync())) {
    return []
  }
  const { scanText } =
    await import('../../../agent-hooks/installation/local-agent-hook-footprint-markers')
  const left = await Promise.all(
    failed.map(async ({ agent, configPath, failureKind }) => {
      // A broken file without a trace of Orca never had its hooks.
      const text = failureKind === 'parse' && (await readFile(configPath, 'utf8').catch(() => null))
      return typeof text === 'string' && scanText(text) === 'absent' ? [] : [agent]
    })
  )
  return left.flat()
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
