import { loadStoredBotGroups } from '../../bots/bot-group-runtime-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcadRelay } from '../orcad-relay'
import type { AiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { installOrcadRelayAndAccount } from '../orcad-orca-account'
import { installHostDaemonProviderRelayRoute } from '../../provider-relay/host-daemon-provider-relay-route'
import { admitOrcadProviderRelaySpawn } from '../host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { persistLocalQuitResumeRecords } from '../../runtime/terminal/stop/persist-local-quit-resume-records'

/** Before the chat journal opens, so chats kept by the daemon across an orcad restart reattach. */
export function installOrcadDaemonProviderRelayRoute(
  daemonStartup: Promise<unknown>,
  store: Pick<Store, 'getSettings' | 'getBots'>
): boolean {
  return installHostDaemonProviderRelayRoute({
    daemonReady: () => daemonStartup,
    appVersion: getAppEnvironment().getVersion(),
    settings: () => store.getSettings(),
    bots: () => store.getBots(),
    admitSpawn: admitOrcadProviderRelaySpawn
  })
}

/** Wires store-backed runtime services that orcad owns once the runtime is constructed. */
export async function attachOrcadRuntimeServices(args: {
  runtime: OrcaRuntimeService
  store: Store
  userDataPath: string
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  attachAccounts: () => void
}): Promise<OrcadRelay> {
  const { runtime, store, userDataPath, registerCleanup } = args
  // Open existing assignments before attaching the status store can restart a limited worker.
  await loadStoredBotGroups(runtime)
  // Agent detection answers RPC before release reclaim, and must count Orca's copies then too.
  const { provideManagedAgentDetection } =
    await import('../../runtime/rpc/methods/host-management/managed-copy-detection')
  provideManagedAgentDetection()

  const { installFirstWorkRenameHookSubscription } =
    await import('../../agent-hooks/first-work/first-work-rename-hook-subscription')
  const { firstWorkRenameDeps } =
    await import('../../agent-hooks/first-work/first-work-rename-runtime')
  registerCleanup(installFirstWorkRenameHookSubscription(firstWorkRenameDeps(store, runtime)))
  const { installAgentTurnWorktreeActivity } =
    await import('../../agent-hooks/runtime/agent-turn-worktree-activity')
  registerCleanup(installAgentTurnWorktreeActivity())

  args.attachAccounts()
  // Desktop starts these with its window; without them Folder projects with a .git never upgrade here (#59360).
  const { setRepoRemoteClientNotifier } = await import('../../ipc/repos/repos-changed-notification')
  setRepoRemoteClientNotifier(runtime)
  const { startLazyFolderRepoGitUpgradeWatch, stopLazyFolderRepoGitUpgradeWatch } =
    await import('../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade')
  startLazyFolderRepoGitUpgradeWatch(store, null)
  registerCleanup(stopLazyFolderRepoGitUpgradeWatch)
  registerCleanup(() => runtime.repositoryForkBackfill.stop())
  // Packaged orcad hydrates login-shell PATH asynchronously; wait so `gh` is on PATH before the one-shot backfill runs.
  if (getAppEnvironment().isPackaged()) {
    const { hydrateAgentCliShellPath } =
      await import('../../agent-hooks/installation/local-agent-cli-presence')
    void hydrateAgentCliShellPath().finally(() => runtime.repositoryForkBackfill.start())
  } else {
    runtime.repositoryForkBackfill.start()
  }
  const { wireGitHubIssueLinkTitleFill } =
    await import('../../github/workspace-links/github-issue-link-title-wiring')
  registerCleanup(wireGitHubIssueLinkTitleFill(store, runtime))
  // No renderer writes this host's PR cache; served reads fill it for worktree.ps and cleanup (#50758).
  const { installHostPRCache } =
    await import('../../github/pull-requests/refresh/host-pr-cache-backfill')
  installHostPRCache(store, runtime)
  const { installOrcadEmulatorBridge } = await import('./orcad-emulator-bridge')
  installOrcadEmulatorBridge(runtime, registerCleanup)
  const relay = await installOrcadRelayAndAccount(runtime, registerCleanup)
  const { configureSharedCloudServices } = await import('../../backend/shared-runtime-construction')
  configureSharedCloudServices(runtime, {
    userDataPath,
    isPackaged: getAppEnvironment().isPackaged(),
    getSettings: () => store.getSettings()
  })
  // Agents here set Google up through a paired desktop's browser or this host's engine; their key and secret stay here.
  const { installGoogleSetupHostWatch } = await import('../../google/google-setup-host-watch')
  const { runtimeBrowserEngineWorktreeIdForTab } =
    await import('../../runtime/browser/installation/runtime-browser-commands-factory')
  const { onRuntimeBrowserEngineTabsChanged } =
    await import('../../runtime/browser/installation/runtime-browser-engine-tab-events')
  registerCleanup(
    installGoogleSetupHostWatch(runtime, {
      getWorktreeIdForTab: runtimeBrowserEngineWorktreeIdForTab,
      onTabsChanged: onRuntimeBrowserEngineTabsChanged,
      engineDownloadsDir: () => getAppEnvironment().getPath('downloads')
    })
  )
  // A headless host dials its own paired servers; one removed by `orca environment rm` must stop.
  const { watchRemovedRuntimeEnvironmentTransports } =
    await import('../../ipc/runtime-environments/catalog/runtime-environment-removed-transports')
  registerCleanup(watchRemovedRuntimeEnvironmentTransports(userDataPath))
  return relay
}

/** Starts session search plus the rule and speech services paired clients read through this host. */
export async function startOrcadHostSearchAndModels(
  store: Store,
  userDataPath: string
): Promise<{ apply(settings: AiVaultSearchSettings): void; dispose(): void } | null> {
  const { installOrcadSessionSearchService } = await import('./orcad-session-search')
  const { sessionSearchScopeCatalogFromStore } =
    await import('../../ai-vault-search/scope/session-search-store-scope-catalog')
  const sessionSearch = await installOrcadSessionSearchService({
    userDataPath,
    getSettings: () => store.getSettings(),
    // Workspace/Project scopes resolve through this host's own registrations, read per search.
    getScopeCatalog: () => sessionSearchScopeCatalogFromStore(store, LOCAL_EXECUTION_HOST_ID)
  })
  getAppEnvironment().onWillQuit(() => sessionSearch?.dispose())

  const { startAgentStateRulesLiveUpdates } =
    await import('../../runtime/agent-state-rules/agent-state-rules-live-update')
  startAgentStateRulesLiveUpdates(store, (rules) =>
    console.info(`[orcad] agent state rules ${rules.version} (${rules.source})`)
  )
  // Paired phones dictate through this host; keep its model loaded the same way the desktop does.
  const { startSpeechModelWarmup } = await import('../../speech/speech-model-warmup')
  startSpeechModelWarmup(store)
  return sessionSearch
}

export async function repairOrcadDuplicatePtyPanes(
  store: Store,
  runtime: OrcaRuntimeService
): Promise<void> {
  const { repairDuplicatePtyPanesOnStart } =
    await import('../../runtime/terminal/identity/moved-pane-owner-rekey')
  // Wait behind earlier writes and persist repair before reconciliation/RPC admission.
  await repairDuplicatePtyPanesOnStart(store, runtime)
}

/** First RPC clients must see a fully published graph. */
export async function publishOrcadRuntimeGraph(
  runtime: OrcaRuntimeService,
  options?: { permanentHeadless?: boolean }
): Promise<void> {
  const { publishHeadlessRuntimeGraph } =
    await import('../../runtime/session-graph/headless-runtime-graph')
  publishHeadlessRuntimeGraph(runtime, options)
  // Only the runtime can identify running shells and install deferred migrated history.
  void runtime.orcadMigration.installPendingShellHistory().catch((error: unknown) => {
    console.error('[orcad-migration] installing pending shell history failed:', error)
  })
}

export async function startOrcadManagedRuntimeReleases(runtime: OrcaRuntimeService): Promise<void> {
  const { reclaimManagedRuntimeReleasesAtLaunch, startManagedRuntimeAutoUpdates } =
    await import('../../runtime/rpc/methods/host-management/managed-runtime-install')
  reclaimManagedRuntimeReleasesAtLaunch(runtime)
  startManagedRuntimeAutoUpdates()
}

export async function maintainOrcadOrchestrationDbAtQuit(
  runtime: OrcaRuntimeService
): Promise<void> {
  const { maintainOrchestrationDbAtQuit } =
    await import('../../runtime/orchestration/db/maintenance/orchestration-db-incremental-conversion')
  await maintainOrchestrationDbAtQuit(runtime, { convert: false })
}

export function sweepOrcadWorktreeTrash(store: Store, signal: AbortSignal): void {
  void import('../../workspaces/removal/worktree-trash')
    .then(async ({ collectWorktreeTrashSweepRoots, sweepStaleWorktreeTrash }) =>
      sweepStaleWorktreeTrash(
        await collectWorktreeTrashSweepRoots(store.getRepos(), store.getSettings(), { signal }),
        { signal }
      )
    )
    .catch((error) => {
      console.warn('[worktrees] Failed to sweep leftover worktree directories:', error)
    })
}

export function registerOrcadRuntimeShutdownSteps(
  runtime: OrcaRuntimeService,
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): void {
  // Run after RPC stops and before final profile flush; capture live agent resume records for restarts.
  registerCleanup(() => persistLocalQuitResumeRecords(runtime, store))
  // Run after RPC stops; later dismissal records save synchronously until exit.
  registerCleanup(() => runtime.closeNotificationDismissals())
  // Stop recovery retries before final profile flush.
  registerCleanup(() => runtime.stopRestoredMailRedrive())
  registerCleanup(() => runtime.stopLegacyWorkerTerminalRecovery())
}
