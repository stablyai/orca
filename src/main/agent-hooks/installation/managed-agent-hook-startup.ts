import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  pendingAgentHookBirthProof,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]
type SettingsReconcileSettings = StartupHookSettings & AgentViewSettings

export type SettingsAgentHookReconcileOptions<TSettings extends SettingsReconcileSettings> = {
  getSettings: () => TSettings | undefined
  /** Already-read settings reused when no new-profile check is pending. */
  initialSettings?: TSettings
  reconcileAgentView?: boolean
  hooks?: {
    hermesOnly: boolean
    userInitiated?: boolean
    keepSharedEntries?: boolean
    shouldHydrateShellPath: boolean
    isCurrent?: () => boolean
    onError?: (error: unknown) => void
  }
}

/** Wait for any pending new-profile check, then reconcile Agent View and managed hooks with fresh settings. */
export function reconcileSettingsAgentHooks<TSettings extends SettingsReconcileSettings>(
  options: SettingsAgentHookReconcileOptions<TSettings>
): Promise<void> {
  const birthProof = pendingAgentHookBirthProof()
  if (!birthProof && options.reconcileAgentView && !options.hooks) {
    const settings = options.initialSettings ?? options.getSettings()
    return settings ? getClaudeAgentViewService().reconcile(settings) : Promise.resolve()
  }
  return (async () => {
    if (birthProof) {
      // A profile created by this launch has no route yet; wait before reconciling hooks or Agent View.
      await birthProof
    }
    if (options.hooks?.isCurrent && !options.hooks.isCurrent()) {
      return
    }
    const settings =
      birthProof || !options.initialSettings ? options.getSettings() : options.initialSettings
    if (!settings) {
      return
    }
    if (options.reconcileAgentView) {
      await getClaudeAgentViewService().reconcile(settings)
    }
    if (!options.hooks || (options.hooks.isCurrent && !options.hooks.isCurrent())) {
      return
    }
    const latestSettings = options.reconcileAgentView ? options.getSettings() : settings
    if (!latestSettings) {
      return
    }
    try {
      const { applyAgentStatusHooksEnabled } = await import('./managed-agent-hook-controls')
      await applyAgentStatusHooksEnabled(
        latestSettings.agentStatusHooksEnabled !== false,
        latestSettings,
        {
          agents: options.hooks.hermesOnly ? ['hermes'] : undefined,
          userInitiated: options.hooks.userInitiated,
          keepSharedEntries: options.hooks.keepSharedEntries,
          shouldHydrateShellPath: options.hooks.shouldHydrateShellPath,
          onInstallError: recordManagedHookInstallFailure,
          shouldContinue: (agent) => {
            const current = options.getSettings()
            return current !== undefined && isAgentStatusHooksEnabledForAgent(current, agent)
          }
        }
      )
    } catch (error) {
      if (options.hooks.onError) {
        options.hooks.onError(error)
      } else {
        throw error
      }
    }
  })()
}

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): void {
  if (!isAgentStatusHooksEnabled(host.getSettings())) {
    return
  }
  void import('./managed-agent-hook-controls')
    .then(({ installManagedAgentHooks: installHooks }) => {
      if (host.isQuitting()) {
        return
      }
      return installHooks(host.getSettings(), {
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      })
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

/** Register desktop Codex and managed agent hook passes behind any pending new-profile check. */
export function startDesktopAgentHooks(host: {
  store: BirthProofStore & { getSettings: () => StartupHookSettings }
  providerMaintenanceReady: Promise<void>
  isPackaged: boolean
  installManagedHooks: boolean
  isQuitting: () => boolean
  resolveCodexLaunchHome: () => string | null
}): void {
  const birthProof = ensureAgentHookBirthProof(host.store)
  const pathReady = host.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve()
  startCodexHooks({
    startAfter: host.providerMaintenanceReady,
    // pathReady is not releasable by early pane spawns, so Codex reconcile never outraces birthProof.
    pathReady: birthProof ? Promise.all([birthProof, pathReady]) : pathReady,
    isEnabled: () => isAgentStatusHooksEnabledForAgent(host.store.getSettings(), 'codex'),
    resolveLaunchHome: host.resolveCodexLaunchHome
  })
  if (host.installManagedHooks) {
    runAfterAgentHookBirthProof(birthProof, () => {
      reconcileStartupManagedAgentHooks({
        getSettings: () => host.store.getSettings(),
        isQuitting: host.isQuitting,
        shouldHydrateShellPath: host.isPackaged
      })
    })
  }
}
