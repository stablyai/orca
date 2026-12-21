import type { Store } from '../../persistence/loading-store/store'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { readAgentHookAdmissionPhase } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  startCodexHooks,
  reconcileCodexHooks
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { readCodexHookWriteError } from '../../codex/hooks/reconciliation/codex-real-home-hook-install'
import {
  ensureAgentHookBirthProof,
  isHookStartupQuitting,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { noteFirstLaunchInstall } from './first-cli-launch-hook-notice'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { recordAgentHookOutcomes } from './agent-hook-outcomes'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

function recordStartupOutcomes(statuses: AgentHookInstallStatus[]): void {
  recordAgentHookOutcomes(statuses, false)
  noteFirstLaunchInstall(statuses)
}

/** Codex's pass reports no status: its write error, else a skip when it installed nothing (no CLI or answer). */
function codexStartupOutcome(status: AgentHookInstallStatus): AgentHookInstallStatus {
  const failed = readCodexHookWriteError(status.configPath)
  if (failed) {
    return { ...status, state: 'error', configPath: failed.path, detail: failed.detail }
  }
  return status.state === 'not_installed' ? { ...status, state: 'skipped' } : status
}

export function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  shouldHydrateShellPath: boolean
}): Promise<void> {
  return import('./managed-agent-hook-controls')
    .then(async ({ installManagedAgentHooks: installHooks, refreshManagedAgentHookScripts }) => {
      if (host.isQuitting()) {
        return
      }
      const settings = host.getSettings()
      const phase = readAgentHookAdmissionPhase(settings)
      if (!phase && !isAgentStatusHooksEnabled(settings)) {
        await refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false })
        return
      }
      // Desktop Codex has its own startup pass, including the selected account.
      const agents = phase
        ? AGENT_HOOK_TARGETS.filter(
            (agent) => agent !== 'codex' && isAgentStatusHooksEnabledForAgent(settings, agent)
          )
        : undefined
      if (agents?.length === 0) {
        return
      }
      const statuses = await installHooks(settings, {
        agents,
        shouldHydrateShellPath: host.shouldHydrateShellPath,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          !host.isQuitting() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      })
      recordStartupOutcomes(statuses)
    })
    .catch((error: unknown) =>
      console.warn('[agent-hooks] failed to reconcile managed hooks on startup:', error)
    )
}

/** Register desktop Codex and managed agent hook passes behind any pending new-profile check. */
export function startDesktopAgentHooks(host: {
  store: BirthProofStore & {
    getSettings: () => StartupHookSettings
    onSettingsChanged?: Store['onSettingsChanged']
  }
  providerMaintenanceReady: Promise<void>
  isPackaged: boolean
  installManagedHooks: boolean
  isQuitting: () => boolean
  resolveCodexAccountHomes: () => string[]
  resolveCodexLaunchHome: () => string | null
}): void {
  const birthProof = ensureAgentHookBirthProof(host.store)
  const pathReady = host.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve()
  let skippedCodex = false
  const waiting = () => readAgentHookAdmissionPhase(host.store.getSettings()) === 'waiting'
  const startManaged = () => {
    void reconcileStartupManagedAgentHooks({
      getSettings: () => host.store.getSettings(),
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
  // Codex installs outside the registry, so its result is read once its pass settles.
  const recordCodex = () =>
    readAgentHookAdmissionPhase(host.store.getSettings()) !== null && isCodexEnabled()
      ? import('../../codex/hooks/installation/hook-service')
          .then(({ codexHookService }) =>
            recordStartupOutcomes([codexStartupOutcome(codexHookService.getStatus())])
          )
          .catch((error: unknown) => console.warn('[agent-hooks] Codex status read failed:', error))
      : undefined
  void startCodexHooks({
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
            await codexHookService.prepareRuntimeHomeForLaunch(
              home,
              undefined,
              isCodexEnabled,
              false
            )
          }
        }
      )
    },
    resolveLaunchHome: host.resolveCodexLaunchHome
  }).then(recordCodex)
  runAfterAgentHookBirthProof(birthProof, () => {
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
        void reconcileCodexHooks({ convertOlderForms: true }).then(recordCodex)
      }
      if (host.installManagedHooks) {
        startManaged()
      }
    })
  })
}
