import { readAgentHookAdmissionPhase } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { startCodexHooks } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  ensureAgentHookBirthProof,
  isHookStartupQuitting,
  runAfterAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import { watchClaudePermissionHookSettings } from './claude-permission-hook-reconcile'
import { captureAgentHookLaunch, trackOmpHookRefresh } from './agent-hook-launch-state'
import { hydrateAgentCliShellPath } from './local-agent-cli-presence'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type StartupHookSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>

export async function reconcileStartupManagedAgentHooks(host: {
  getSettings: () => StartupHookSettings
  isQuitting: () => boolean
  loginHomesReady?: Promise<void>
  desktop?: boolean
}): Promise<void> {
  try {
    const ready = () =>
      !host.isQuitting() && readAgentHookAdmissionPhase(host.getSettings()) !== 'waiting'
    if (!ready()) {
      return
    }
    const refreshExtensions = (agent: 'pi' | 'omp') => {
      const current = captureAgentHookLaunch(agent)
      const enabled = () =>
        ready() && current() && isAgentStatusHooksEnabledForAgent(host.getSettings(), agent)
      if (!enabled()) {
        return
      }
      const refresh = import('../../pi/managed-extensions/titlebar-extension-service').then(
        ({ piTitlebarExtensionService }) =>
          piTitlebarExtensionService.refreshInstalledStatusExtensions(agent, enabled)
      )
      // Only OMP needs the extension path before the shell starts.
      return agent === 'omp' ? trackOmpHookRefresh(refresh) : refresh
    }
    const grokCurrent = captureAgentHookLaunch('grok')
    await Promise.all([
      // Grok and Kiro need login-shell homes. OMP must be ready for earlier shells.
      Promise.resolve(host.loginHomesReady)
        .then(() => import('./managed-agent-hook-controls'))
        .then(async ({ refreshManagedAgentHookScripts }) => {
          if (ready()) {
            await refreshManagedAgentHookScripts(
              {
                resolveWindowsRuntimePath: false,
                resumeWindowsGrok:
                  host.desktop && process.platform === 'win32'
                    ? () =>
                        ready() &&
                        grokCurrent() &&
                        isAgentStatusHooksEnabledForAgent(host.getSettings(), 'grok')
                    : undefined
              },
              host.getSettings()
            )
          }
        }),
      refreshExtensions('omp'),
      refreshExtensions('pi')
    ])
  } catch (error) {
    console.warn('[agent-hooks] script refresh failed:', error)
  }
}

export function startDesktopAgentHooks(host: {
  store: BirthProofStore & {
    getSettings: () => StartupHookSettings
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
  if (host.installManagedHooks) {
    watchClaudePermissionHookSettings(host.store, host.isQuitting)
  }
  const startManaged = () => {
    void reconcileStartupManagedAgentHooks({
      desktop: true,
      getSettings: () => host.store.getSettings(),
      isQuitting: birthProof ? () => isHookStartupQuitting(host.store) : host.isQuitting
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
    isAdmitted: () => readAgentHookAdmissionPhase(host.store.getSettings()) !== null,
    resolveAccountHomes: () => ({ mirrored: host.resolveCodexAccountHomes() }),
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
  if (host.installManagedHooks) {
    runAfterAgentHookBirthProof(birthProof, startManaged)
  }
}
