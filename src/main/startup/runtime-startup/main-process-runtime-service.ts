import {
  desktopWorkspaceSleepPlatform,
  installDesktopWorkspaceVmWaker
} from '../../runtime/construction/desktop-workspace-services'
import { forgetServersExcept } from '../../runtime/workspace-layout/remote-server-removed-servers'
import {
  setAfterRuntimeEnvironmentRemoval,
  setForgetRemovedRuntimeEnvironments,
  setBeforeRuntimeEnvironmentRemoval
} from '../../runtime/environments/catalog/runtime-environment-removal-hooks'
import { wireRecipeWorkspaceRemoval } from '../../ephemeral-vm/recipe-workspace-removal-wiring'
import { wireGitHubIssueLinkTitleFill } from '../../github/workspace-links/github-issue-link-title-wiring'
import {
  applySessionSearchSettingsChange,
  installChildSessionSearchService
} from '../../ai-vault-search/session-search-enablement'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { sessionSearchScopeCatalogFromStore } from '../../ai-vault-search/scope/session-search-store-scope-catalog'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { clearProviderPtyState } from '../../ipc/pty/provider/state-cleanup'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { loadAgentSessionClaimSigner } from '../../runtime/agent-session/ownership/agent-session-claim-identity'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import {
  daemonOwnsFreshPersistentPtys,
  canRecoverPersistentLocalPtys
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { createOrchestrationEnvironmentTransport } from '../../runtime/environments/requests/orchestration-environment-transport'
import { lazyHostPoolRecipes } from '../../runtime/environments/pools/lazy-host-pool-recipes'
import { installHostPoolRecipes } from '../../runtime/orchestration/hosts/pools/host-pool-recipe-port'
import { wireFleetPieces } from '../../fleet/fleet-integration-wiring'
import { mayHoldGatewayCredentials } from '../../runtime/orchestration/db/hosts/host-gateway-cert-store'
import { createRemoteServerLayoutTransport } from '../../runtime/environments/workspace-layout/remote-server-layout-transport'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../../runtime/environments/status/runtime-environment-verified-transitions'
import { onRuntimeEnvironmentStatusPublished } from '../../runtime/environments/status/runtime-environment-status-owner'
import { installOrcadMigrationSettledServerDrafts } from '../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-source-retention'
import { readStayingHandOver } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-staying-hand-over'
import { readKeptWslMoveUnsavedEdits } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-unsaved-edits'
import { isWslMoveWindowWriteHeld } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { installWslOrcadAccountShim } from '../wsl-startup/wsl-orcad-account-env-wiring'
import { codexStructuredLaunchHomeResolvers } from '../agent-accounts/codex-launch-preparation'
import { recordObservedAgentStatusPaneIdentity } from '../../runtime/terminal/identity/agent-status-observed-pane-identity'
import { bindTerminalPaneStatusLifecycle } from '../../ipc/pty/pane/terminal-pane-status-lifecycle'
import { startAgentStateRulesLiveUpdates } from '../../runtime/agent-state-rules/agent-state-rules-live-update'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { installLegacyJournalRetirementReporting } from '../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-reporting'
import { providePairedDesktopComputerName } from '../../runtime/environments/connections/paired-desktop-account-declaration'
import type { RuntimeDesktopHostPorts } from '../../host/runtime-desktop-host-ports'
import { fullAppWindows, onAppWindowsChanged } from '../../window/app-window-registry'
import {
  attachSharedRuntimeHostPorts,
  bindSharedRuntimeAgentHooks,
  configureSharedCloudServices,
  createSharedOrcaRuntime
} from '../../backend/shared-runtime-construction'

export type DesktopRuntimeServiceDeps = {
  store: Store
  stats: StatsCollector
  userDataPath: string
  isPackaged: boolean
  servedOrcaProfileId: string | undefined
  desktopHost: RuntimeDesktopHostPorts
  awaitLocalPtyProviderStartup?: () => Promise<void>
  registerCleanup: (cleanup: () => void) => void
}

export function initializeMainProcessRuntime(
  core: DesktopCore,
  deps: DesktopRuntimeServiceDeps
): OrcaRuntimeService {
  const { store, stats, userDataPath } = deps
  // Desktop and headless serve alike: whichever runs the profile's cleanup reports through here.
  installLegacyJournalRetirementReporting()
  // Worker pools run their environment recipes and pair servers through this host's catalog.
  installHostPoolRecipes(
    lazyHostPoolRecipes(async (environmentId) => {
      const { invalidateRuntimeEnvironmentTransport } =
        await import('../../runtime/environments/saved-runtime-environments')
      await invalidateRuntimeEnvironmentTransport(environmentId)
    })
  )
  // Process-scope subscription covers desktop, headless serve and fleet status.
  const { runtime, observedPaneIdentities } = createSharedOrcaRuntime({
    store,
    stats,
    agentSessionClaimSigner: loadAgentSessionClaimSigner(
      getProfileUserDataPath(),
      getProfileUserDataPath()
    ),
    agentHookServer,
    attestAgentHookCompatibilityAuthority: true,
    servedOrcaProfileId: deps.servedOrcaProfileId,
    skillTransactionRecovery: core.skillTransactionRecovery,
    // Paired/local settings writes must reconcile the scanner child through the same path.
    applySessionSearchSettings: applySessionSearchSettingsChange,
    workspaceSleepPlatform: desktopWorkspaceSleepPlatform(store, () => userDataPath),
    desktopHost: deps.desktopHost,
    ptyHost: {
      onPtyStopped: clearProviderPtyState,
      canRecoverPersistentLocalPtys,
      areFreshLocalPtysPersistent: () => daemonOwnsFreshPersistentPtys(),
      ...(deps.awaitLocalPtyProviderStartup
        ? { awaitLocalPtyProviderStartup: deps.awaitLocalPtyProviderStartup }
        : {})
    },
    pairedEnvironments: {
      // Resolve per call: the RPC server/device registry is constructed later with this runtime.
      getPairedDeviceName: (pairedDeviceId) =>
        core.runtimeRpc?.pairedDeviceName(pairedDeviceId) ?? null,
      getPairedDeviceAccount: (pairedDeviceId, connectionClaim) =>
        core.runtimeRpc?.pairedDeviceTypist(pairedDeviceId, connectionClaim) ?? null,
      orchestrationEnvironmentTransport: {
        ...createOrchestrationEnvironmentTransport(),
        onEnvironmentVerified: (listener) =>
          onRuntimeEnvironmentStatusPublished(trackRuntimeEnvironmentVerifiedTransitions(listener))
      }
    },
    accounts: {
      prepareClaudeAuth: (target) => core.claudeRuntimeAuth!.prepareForClaudeLaunch(target),
      // Provide managed Codex homes here for desktop and headless session discovery; core IPC registration is window-only.
      getAdditionalAiVaultCodexHomePaths: () =>
        core.codexRuntimeHome?.getHostCodexHomePathsForSessionDiscovery() ?? [],
      // Adoption passes its native system home as a second argument; forward it or the
      // preparation would silently fall back to the settings-resolved source home.
      prepareAiVaultSessionResume: async (request, nativeSystemHomePath?: string) => {
        const [
          { codexAiVaultSessionResumePreparation },
          { resolveHostCodexSessionSourceHome },
          { prepareCodexPinnedLaunchHome }
        ] = await Promise.all([
          import('../../codex/history/resume/codex-ai-vault-session-resume'),
          import('../../codex/history/rollouts/codex-session-source-home'),
          import('../agent-accounts/codex-session-resume-launch')
        ])
        return codexAiVaultSessionResumePreparation(() => ({
          runtimeHome: core.codexRuntimeHome,
          systemCodexHomePath: resolveHostCodexSessionSourceHome(store.getSettings()),
          preparePinnedLaunchHome: (home) => prepareCodexPinnedLaunchHome(home)
        }))(request, nativeSystemHomePath)
      },
      ...codexStructuredLaunchHomeResolvers,
      prepareCodexCatalogProbeHome: (homePath) =>
        core.codexRuntimeHome?.prepareHostCodexHomeForReadOnlyAppServer(
          homePath,
          resolveTuiAgentLaunchEnv('codex', store.getSettings())
        )
    }
  })
  // Both desktop and headless serve own a host-local search service.
  const sessionSearch = installChildSessionSearchService({
    dataRoot: getCanonicalUserDataPath(),
    getSettings: () => store.getSettings(),
    // Read the host catalog per search so added repos/renamed workspaces are immediately in scope.
    getScopeCatalog: () => sessionSearchScopeCatalogFromStore(store, LOCAL_EXECUTION_HOST_ID)
  })
  deps.registerCleanup(() => sessionSearch?.dispose())
  // Desktop and headless hosts each evaluate their own panes' rules.
  startAgentStateRulesLiveUpdates(store, (rules) =>
    recordDurableCrashBreadcrumb('agent_state_rules_active', rules)
  )
  wireRecipeWorkspaceRemoval(runtime, store, () => userDataPath)
  // Each host titles its own workspaces' untitled GitHub issue links once, when they are linked.
  const disposeIssueLinkTitleFill = wireGitHubIssueLinkTitleFill(store, runtime)
  deps.registerCleanup(disposeIssueLinkTitleFill)
  bindTerminalPaneStatusLifecycle(runtime, store)
  core.runtime = runtime
  // Wire the single ownership reader at runtime creation so desktop, serve, and no-profile paths never run unwired.
  setWindowOwnershipReader(runtime.parts.window.windowOwnership)
  deps.registerCleanup(() => setWindowOwnershipReader(null))
  providePairedDesktopComputerName(() => runtime.parts.host.readMachineName())
  installDesktopWorkspaceVmWaker(runtime, () => userDataPath)
  runtime.attachAgentStatusStore(agentHookServer)
  agentHookServer.subscribeEnrichedStatus((enriched) =>
    recordObservedAgentStatusPaneIdentity(observedPaneIdentities, enriched, runtime)
  )
  deps.registerCleanup(
    bindSharedRuntimeAgentHooks(runtime, agentHookServer, observedPaneIdentities)
  )
  // Main owns paired-server upstream layout streams.
  const { remoteServerLayouts } = runtime.parts.layout
  remoteServerLayouts.partitions.initialize(getProfileUserDataPath(), {
    getLiveWindowKeys: () => fullAppWindows().map((entry) => entry.windowKey),
    readStoredSession: (hostId) => store.getWorkspaceSession(hostId),
    listSavedSessionHostIds: () => store.getWorkspaceSessionHostIds(),
    flushStoredSessions: () =>
      store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true }),
    onHandBackToStore: (hostId, session) => {
      store.parts.sessions.handBackDowngradedRuntimeSession(hostId, session)
    },
    readMovedDrafts: (id) => {
      const staying = readStayingHandOver(userDataPath, id)
      return staying ? staying.release : readKeptWslMoveUnsavedEdits(store, userDataPath, id)
    },
    isMoveReloadPending: isWslMoveWindowWriteHeld,
    onFreezeChanged: (environmentId, frozen) => {
      for (const entry of fullAppWindows()) {
        if (!entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()) {
          entry.window.webContents.send('session:pure-client-frozen-changed', {
            environmentId,
            frozen
          })
        }
      }
    }
  })
  installOrcadMigrationSettledServerDrafts(remoteServerLayouts.partitions.overlay)
  deps.registerCleanup(() => installOrcadMigrationSettledServerDrafts(null))
  const detachWindowWatch = onAppWindowsChanged((event) => {
    if (event.type === 'unregistered' && event.entry.trust === 'full') {
      remoteServerLayouts.onWindowClosed(event.entry.windowKey)
    }
  })
  const detachRemoteLayouts = remoteServerLayouts.attachTransport(
    createRemoteServerLayoutTransport(() => userDataPath)
  )
  deps.registerCleanup(() => {
    detachWindowWatch()
    detachRemoteLayouts()
    remoteServerLayouts.dispose()
  })

  attachSharedRuntimeHostPorts(runtime, {
    desktopHost: deps.desktopHost
  })
  runtime.parts.orchestration.startupWorkerAuthority.begin()
  const pairedServerAskRemoval = () =>
    import('../../runtime/orchestration/federation/paired-server-asks/paired-server-ask-removal')
  // Best effort while the credential still exists: what is owed goes back and the server hears it.
  setBeforeRuntimeEnvironmentRemoval(async (environmentId) => {
    // An unjoined host's gateway tokens die with it; with none ever issued there is nothing to load.
    if (
      mayHoldGatewayCredentials(runtime.parts.orchestration.getOrchestrationDb(), environmentId)
    ) {
      const { revokeGatewayLaunchesOfEnvironment } =
        await import('../../runtime/orchestration/hosts/credential-gateway/credential-gateway-runtime')
      revokeGatewayLaunchesOfEnvironment(runtime, environmentId)
    }
    return (await pairedServerAskRemoval()).settlePairedServerAsksOnRemoval(runtime, environmentId)
  })
  setForgetRemovedRuntimeEnvironments((isKept) => forgetServersExcept(remoteServerLayouts, isKept))
  setAfterRuntimeEnvironmentRemoval(async (environmentId) => {
    remoteServerLayouts.forgetEnvironment(environmentId, { removeLastSeen: true })
    ;(await pairedServerAskRemoval()).settleRemovedPairedServerAsks(runtime, environmentId)
  })
  wireFleetPieces(runtime, deps.registerCleanup)
  return runtime
}

export function configureRuntimeServices(
  core: DesktopCore,
  runtime: OrcaRuntimeService,
  {
    store,
    userDataPath,
    isPackaged
  }: Pick<DesktopRuntimeServiceDeps, 'store' | 'userDataPath' | 'isPackaged'>
): void {
  const claudeAccounts = core.claudeAccounts
  const codexAccounts = core.codexAccounts
  const rateLimits = core.rateLimits
  if (!claudeAccounts || !codexAccounts || !rateLimits) {
    throw new Error('Account services must be initialized before runtime wiring')
  }
  configureSharedCloudServices(runtime, {
    userDataPath,
    isPackaged,
    getSettings: () => store.getSettings()
  })
  runtime.parts.host.accounts.setServices({ claudeAccounts, codexAccounts, rateLimits })
  installWslOrcadAccountShim(store)
  runtime.parts.host.accounts.setCommitMessageAgentEnvironment({
    // Resolve every Codex launch through runtime-home, including default-account hooks/auth.
    prepareForCodexLaunch: async (target) => {
      const { prepareCodexRuntimeHomeForLaunch } =
        await import('../agent-accounts/codex-launch-preparation')
      return prepareCodexRuntimeHomeForLaunch(target)
    },
    prepareForClaudeLaunch: (target) => core.claudeRuntimeAuth!.prepareForClaudeLaunch(target),
    resolveBaseEnvironment: async () => {
      const { resolveHostAgentBaseEnvironment } =
        await import('../../runtime/agent-session/environment/structured-agent-shell-environment')
      return resolveHostAgentBaseEnvironment(store.getSettings())
    }
  })
}
