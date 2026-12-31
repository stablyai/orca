import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { isWslAgentHookRelayEnabled } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { recoverRestoredTerminals } from './reboot-recovery'
import { getLocalPtyProvider } from '../../providers/pty/registry'
import { reconcileCodexPaneAccountsWithLivePtys } from '../../codex/configuration/homes/codex-pane-account-registry'
import { inspectRecordedRetainedCodexPanes } from '../../codex/configuration/homes/codex-retained-pane-inspection'
import { pendingAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import {
  getDaemonProvider,
  listLiveDaemonPtyIds
} from '../../daemon/providers/lifecycle/daemon-provider-state'

export function desktopStatusSweep(
  isDesktop: boolean,
  runtime: OrcaRuntimeService,
  store: Store,
  localPtyReady: Promise<void>
) {
  return isDesktop
    ? () => {
        void localPtyReady.then(() => {
          if (!isHostShuttingDown()) {
            startRestoredStatusSweep(runtime, store)
          }
        })
      }
    : undefined
}

export function startRestoredStatusSweep(
  runtime: OrcaRuntimeService | null,
  store: Store | null
): void {
  void sweepRestoredStatusesAgainstLocalPtys(runtime, store).catch((error) =>
    console.warn('[agent-hooks] restored-status dead-terminal sweep failed:', error)
  )
}

/** Runs once provider and hook hydration settle, so targeted PTY liveness can answer. */
async function sweepRestoredStatusesAgainstLocalPtys(
  runtime: OrcaRuntimeService | null,
  store: Store | null
): Promise<void> {
  if (!store) {
    return
  }
  const provider = getDaemonProvider()
  if (!provider) {
    runtime?.parts.agents.agentTransitions.seedRestoredRows()
    await runtime?.parts.sidebar.sidebarFacts?.reconcileSortStampTiers(getLocalPtyProvider())
    return
  }
  if (
    process.platform === 'win32' &&
    isWslAgentHookRelayEnabled() &&
    agentHookServer.buildPtyEnv().ORCA_AGENT_HOOK_PORT
  ) {
    void import('../../agent-hooks/wsl-relay/wsl-daemon-pane-sessions')
      .then(({ restoreDaemonWslHookRelays }) => restoreDaemonWslHookRelays(provider))
      .catch((error) => console.warn('[agent-hooks] WSL relay restore failed:', error))
  }
  await recoverRestoredTerminals(runtime, store, agentHookServer, provider)
  runtime?.parts.agents.agentTransitions.seedRestoredRows()
  await runtime?.parts.sidebar.sidebarFacts?.reconcileSortStampTiers(provider)
}

export async function reconcileRetainedCodexPanes(
  home: CodexRuntimeHomeService | null,
  getSettings: () => ReturnType<Store['getSettings']> | undefined,
  mode: 'main' | 'backend'
): Promise<void> {
  // Retained shells keep their launch-time Codex home despite routing changes.
  const { hasRetainedManagedHostPane, hasAnyRetainedCodexPane } =
    await inspectRecordedRetainedCodexPanes()
  if (home && hasAnyRetainedCodexPane) {
    const livePtyIds = await reconcileCodexPaneAccountsWithLivePtys(listLiveDaemonPtyIds)
    if (!livePtyIds && mode === 'backend') {
      return
    }
    if (livePtyIds && hasRetainedManagedHostPane) {
      // Each grant can launch an app server. Keep them off the startup path.
      const settings = getSettings()
      const runtimeHomePaths = home.getRetainedHostCodexHookHomePaths(livePtyIds)
      const birthProof = pendingAgentHookBirthProof()
      const imports = Promise.all([
        import('../../codex/hooks/installation/retained-codex-hook-state'),
        import('../../codex/hooks/installation/hook-service')
      ])
      const ready = birthProof ? Promise.all([imports, birthProof]).then(([mods]) => mods) : imports
      void ready
        .then(([{ reconcileRetainedCodexHookHomes }, { codexHookService }]) =>
          reconcileRetainedCodexHookHomes({
            hookService: codexHookService,
            settings: birthProof ? getSettings() : settings,
            getSettings,
            runtimeHomePaths
          })
        )
        .catch((error) =>
          console.warn('[codex-hook-service] retained Codex home reconcile failed:', error)
        )
    }
  }
  // Retained shells may invoke Codex as soon as the startup gate opens.
  home?.reconcileLegacySharedHomeForRetainedPanes()
}
