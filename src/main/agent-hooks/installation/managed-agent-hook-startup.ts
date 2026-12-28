import type { Store } from '../../persistence/loading-store/store'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import {
  normalizeAgentHookRemovalPending,
  readAgentHookAdmissionPhase
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isWslHostOrcadProcessAsync } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  startCodexHooks,
  reconcileCodexHooks
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  isHookStartupQuitting,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { watchClaudePermissionHookSettings } from './claude-permission-hook-reconcile'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { pluginAgents } from './managed-agent-hook-status-report'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks, PendingRemovalStore } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  clearPendingRemovals?: (agents: readonly AgentHookTarget[]) => Promise<void>
  isQuitting: () => boolean
  birthProof?: boolean
  shouldHydrateShellPath: boolean
}): Promise<void> {
  return import('./managed-agent-hook-controls')
    .then(
      async ({
        installManagedAgentHooks: installHooks,
        refreshManagedAgentHookScripts,
        removePendingManagedAgentHooks
      }) => {
        if (host.isQuitting()) {
          return
        }
        if (normalizeAgentHookRemovalPending(host.getSettings().agentHookRemovalPending)) {
          await removePendingManagedAgentHooks({
            getSettings: host.getSettings,
            isQuitting: host.isQuitting,
            keepSharedEntries: isWslHostOrcadProcessAsync,
            onRemoved: host.clearPendingRemovals
          })
          if (host.isQuitting()) {
            return
          }
        }
        const settings = host.getSettings()
        const phase = readAgentHookAdmissionPhase(settings)
        if (!phase && !isAgentStatusHooksEnabled(settings)) {
          await refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false })
          return
        }
        // Desktop Codex has its own startup pass, including the selected account.
        const agents = phase
          ? [...AGENT_HOOK_TARGETS, ...pluginAgents].filter(
              (agent) => agent !== 'codex' && isAgentStatusHooksEnabledForAgent(settings, agent)
            )
          : undefined
        if (agents?.length === 0) {
          return
        }
        await installHooks(settings, {
          agents,
          birthProof: host.birthProof,
          probeHelper: true,
          shouldHydrateShellPath: host.shouldHydrateShellPath,
          onInstallError: recordManagedHookInstallFailure,
          shouldContinue: (agent) =>
            !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
        })
      }
    )
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

/** Register desktop Codex and managed agent hook passes behind any pending new-profile check. */
export function startDesktopAgentHooks(host: {
  store: BirthProofStore &
    PendingRemovalStore & {
      getSettings: () => StartupHookSettings
      onSettingsChanged?: Store['onSettingsChanged']
    }
  providerMaintenanceReady: Promise<void>
  isPackaged: boolean
  installManagedHooks: boolean
  isQuitting: () => boolean
  resolveCodexAccountHomes: () => string[]
  resolveCodexLaunchHome: () => string | null
}): () => void {
  const birthProof = ensureAgentHookBirthProof(host.store)
  const pathReady = host.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve()
  const stopPermissionWatch = host.installManagedHooks
    ? watchClaudePermissionHookSettings(host.store, host.isQuitting)
    : undefined
  let stopWaiting: (() => void) | undefined
  let disposed = false
  let skippedCodex = false
  const waiting = () => readAgentHookAdmissionPhase(host.store.getSettings()) === 'waiting'
  const startManaged = () => {
    void reconcileStartupManagedAgentHooks({
      getSettings: () => host.store.getSettings(),
      clearPendingRemovals: async (agents) => {
        const { clearAgentHookRemovalPending } = await import('./managed-agent-hook-controls')
        await clearAgentHookRemovalPending(host.store, agents)
      },
      birthProof: !!birthProof,
      isQuitting: birthProof ? () => isHookStartupQuitting(host.store) : host.isQuitting,
      shouldHydrateShellPath: host.isPackaged
    })
  }
  const isCodexEnabled = () => {
    const settings = host.store.getSettings()
    return (
      isAgentStatusHooksEnabledForAgent(settings, 'codex') &&
      (readAgentHookAdmissionPhase(settings) === null || !host.isQuitting())
    )
  }
  startCodexHooks({
    startAfter: host.providerMaintenanceReady,
    // pathReady is not releasable by early pane spawns, so Codex reconcile never outraces birthProof.
    pathReady: birthProof ? Promise.all([birthProof, pathReady]) : pathReady,
    isEnabled: birthProof
      ? () => !isHookStartupQuitting(host.store) && isCodexEnabled()
      : isCodexEnabled,
    onDisabled: () => {
      skippedCodex = waiting()
    },
    isAdmitted: () => readAgentHookAdmissionPhase(host.store.getSettings()) !== null,
    resolveAccountHomes: host.resolveCodexAccountHomes,
    prepareManagedHome: (home) => {
      return import('../../codex/hooks/installation/hook-service').then(
        async ({ codexHookService }) => {
          if (!host.isQuitting() && isCodexEnabled() && host.resolveCodexLaunchHome() === home) {
            return await codexHookService.prepareRuntimeHomeForLaunch(
              home,
              undefined,
              isCodexEnabled,
              false
            )
          }
          return undefined
        }
      )
    },
    resolveLaunchHome: host.resolveCodexLaunchHome
  })
  runAfterAgentHookBirthProof(birthProof, () => {
    if (disposed) {
      return
    }
    if (!waiting()) {
      if (host.installManagedHooks) {
        startManaged()
      }
      return
    }
    const unsubscribe = host.store.onSettingsChanged?.((updates, settings) => {
      if (!('agentHookAdmission' in updates) || waiting()) {
        return
      }
      unsubscribe?.()
      stopWaiting = undefined
      // Explicit commands have their own install pass.
      const admission = settings.agentHookAdmission
      if (
        host.isQuitting() ||
        admission?.version !== 3 ||
        (admission.phase !== 'awaiting_launch' && !admission.autoOff)
      ) {
        return
      }
      if (skippedCodex && isCodexEnabled()) {
        void reconcileCodexHooks({ convertOlderForms: true })
      }
      if (host.installManagedHooks) {
        startManaged()
      }
    })
    stopWaiting = unsubscribe
  })
  return () => {
    disposed = true
    stopWaiting?.()
    stopWaiting = undefined
    stopPermissionWatch?.()
  }
}
