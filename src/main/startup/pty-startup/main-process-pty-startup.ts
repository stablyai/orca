import {
  installProviderOwnerScope,
  installProviderProcessHost
} from '../../provider-process/provider-process-spawn'
import {
  initializeAppProviderOwnerScope,
  wrapProviderOwnerInTerminalScope
} from '../../daemon/process-scopes/terminal-scopes-runtime'
import { configureKeptToolGrants } from '../../bots/tool-relay/kept-tool-grants'
import {
  adoptExistingLazyRelayClients,
  ensureLazyRelayClient
} from '../../daemon/provider-relay/lazy-relay-daemon-host'
import { installProviderRelayRoute } from '../../provider-relay/app-provider-relays'
import { connectedRelayClient } from '../../provider-relay/provider-relay-connected-client'
import { nativeChatIdleStopMs } from '../../../shared/native-chat/settings/native-chat-idle-stop'
import { recordCodexMigrationPtySpawn } from '../../codex/history/backfill/desktop-codex-session-migration'
import { app } from 'electron'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isLocalExecutionHost } from '../../../shared/execution-host/execution-host'
import { classifyError } from '../../telemetry/classify-error'
import { track } from '../../telemetry/client'
import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import {
  getCurrentDaemonLastAuthenticatedIdentity,
  getDaemonProvider,
  getDaemonEndpointFacts,
  getProviderProcessHostClient,
  getProviderRelayHostClient,
  getProviderRelayHostClients,
  listLiveDaemonPtyIds
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { reportDaemonPtyCwdVerdict } from '../../daemon/observability/daemon-adoption-telemetry-event'
import { initDaemonPtyProvider } from '../../daemon/providers/lifecycle/daemon-provider-init'
import { newerDaemonUnreachable } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { resolveTerminalSpawnAdmissionMode } from '../../daemon/admission/terminal-spawn-admission-mode'
import {
  hasAnyRecordedLegacyWslCodexPane,
  hasRecordedManagedHostCodexPane,
  reconcileCodexPaneAccountsWithLivePtys
} from '../../codex/configuration/homes/codex-pane-account-registry'
import type { CodexPaneHomeRoute } from '../../codex/configuration/homes/codex-pane-account-registry-types'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { createLocalTmuxManagedPtyResolver } from '../../agent-hooks/observations/local-tmux-managed-pty'
import { installLocalHookRootEvidence } from '../../agent-hooks/observations/local-hook-root-evidence'
import {
  indexPersistedPaneKeyPtyIds,
  resolveAgentWorkspaceExecutionHostId,
  retireRestoredStatusesWithDeadTerminals
} from '../../agent-hooks/observations/restored-status-dead-terminal-sweep'
import { startFirstWindowStartupServices } from './first-window-startup-services'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import type { WindowsDesktopStartupServices } from '../shell-environment/windows-desktop-shell-path-startup'
import type { RuntimeWorktreeLifecycleEvent } from '../../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { mainProcessState as state } from '../main-process-state'
import { shortPluginBranchName } from '../../../shared/plugins/events/plugin-events'
import { notifyWorkspaceCreatedPluginHook } from '../../plugins/hooks/workspace-create-plugin-hook'
import { pluginListedWorkspaceId } from '../../plugins/workers/host-api/plugin-workspace-projection'

export function emitPluginWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
  const folder = parseWorkspaceKey(event.worktreeId)?.type === 'folder'
  if (event.kind === 'created') {
    notifyWorkspaceCreatedPluginHook({ ...event, folder })
  }
  // Public worktree events retain their Git-only scope.
  if (folder) {
    return
  }
  const workspaceListId = pluginListedWorkspaceId({
    id: event.worktreeId,
    identityKey: event.identityKey
  })
  const identity = {
    workspaceId: event.worktreeId,
    ...(workspaceListId ? { workspaceListId } : {}),
    kind: 'worktree',
    path: event.path
  }
  state.core.pluginService?.emitEvent(
    event.kind === 'created' ? 'workspace.created' : 'workspace.removed',
    event.kind === 'created'
      ? { ...identity, branch: shortPluginBranchName(event.branch) }
      : identity
  )
}

export function handleCodexHomePtySpawned(args: {
  id: string
  codexHomePath: string | null
  reattached?: boolean
  reattachedHomeRoute?: CodexPaneHomeRoute | null
  launchEnv?: NodeJS.ProcessEnv
  startedAt?: Date
  startedSequence?: number
}): void {
  recordCodexMigrationPtySpawn(state.core.codexSessionMigration, state.core.codexRuntimeHome, args)
}

export function handlePtyExit(id: string, exitSequence: number): void {
  state.core.codexSessionMigration?.finishLaunch(id, exitSequence)
}

/** Runs once provider and hook hydration settle, so targeted PTY liveness can answer. */
async function sweepRestoredStatusesAgainstLocalPtys(): Promise<void> {
  const store = state.store
  const provider = getDaemonProvider()
  if (!store || !provider) {
    return
  }
  const persistedPtyIdByPaneKey = indexPersistedPaneKeyPtyIds(
    store.getWorkspaceSession().terminalLayoutsByTabId ?? {}
  )
  await retireRestoredStatusesWithDeadTerminals({
    server: agentHookServer,
    probePtyLiveness: (ptyId) => provider.probePtyLiveness(ptyId),
    isLocalExecutionHost: (worktreeId) =>
      isLocalExecutionHost(
        resolveAgentWorkspaceExecutionHostId(worktreeId, {
          getRepo: (repoId) => store.getRepo(repoId),
          getWorktreeMeta: (resolvedWorktreeId) => store.getWorktreeMeta(resolvedWorktreeId),
          getFolderWorkspace: (folderWorkspaceId) => store.getFolderWorkspace(folderWorkspaceId),
          getProjectGroups: () => store.getProjectGroups()
        })
      ),
    getBoundPtyIdForPaneKey: getPtyIdForPaneKey,
    getPersistedPtyIdForPaneKey: (paneKey) => persistedPtyIdByPaneKey.get(paneKey)
  })
  state.core.runtime?.agentTransitions.seedRestoredRows()
  await state.core.runtime?.sidebarFacts?.reconcileSortStampTiers(provider)
}

export function startTerminalRuntimeStartupServices(): WindowsDesktopStartupServices {
  // One inventory read serves hook acquisition and tmux status.
  agentHookServer.setTmuxManagedPtyResolver(
    createLocalTmuxManagedPtyResolver(installLocalHookRootEvidence(agentHookServer))
  )
  logStartupMilestone('first-window-startup-services-start')
  const startupServices = startFirstWindowStartupServices({
    // Desktop/serve must adopt the persistent provider before terminals or renderers exist.
    startDaemonPtyProvider: async (signal) => {
      logStartupMilestone('startup-service-start', { service: 'daemon-pty-provider' })
      // Only GUI macOS daemons follow login-session death; serve must survive SSH disconnect.
      await initDaemonPtyProvider(signal, {
        macosLoginSessionWatch: process.platform === 'darwin' && !state.isServeMode,
        // Desktop and serve share one per-machine restore budget (D1 Q1).
        spawnAdmission: resolveTerminalSpawnAdmissionMode()
      })
      if (process.platform === 'linux' && !state.isServeMode) {
        void initializeAppProviderOwnerScope(getDaemonEndpointFacts()?.pidPath ?? null)
      }
      const { restartLocalTerminalsAfterElevation } =
        await import('../../windows/windows-administrator-restart')
      await restartLocalTerminalsAfterElevation(signal)
      // Retained shells keep their launch-time Codex home despite routing changes.
      const hasRetainedManagedHostPane = hasRecordedManagedHostCodexPane()
      if (
        state.core.codexRuntimeHome &&
        (hasRetainedManagedHostPane || hasAnyRecordedLegacyWslCodexPane())
      ) {
        const livePtyIds = await listLiveDaemonPtyIds()
        if (livePtyIds) {
          reconcileCodexPaneAccountsWithLivePtys(livePtyIds)
          const settings = state.store?.getSettings()
          // #16441: retained homes may each need an app-server grant; awaiting N sessions delays first paint, while shells cannot invoke Codex before provider readiness.
          if (hasRetainedManagedHostPane) {
            const runtimeHomePaths =
              state.core.codexRuntimeHome.getRetainedHostCodexHookHomePaths(livePtyIds)
            void Promise.all([
              import('../../codex/hooks/installation/retained-codex-hook-state'),
              import('../../codex/hooks/installation/hook-service')
            ])
              .then(([{ reconcileRetainedCodexHookHomes }, { codexHookService }]) =>
                reconcileRetainedCodexHookHomes({
                  hookService: codexHookService,
                  hooksEnabled: isAgentStatusHooksEnabledForAgent(settings, 'codex'),
                  runtimeHomePaths
                })
              )
              .catch((error) =>
                console.warn('[codex-hook-service] retained Codex home reconcile failed:', error)
              )
          }
        }
      }
      // Retained shells may invoke Codex as soon as the startup gate opens.
      state.core.codexRuntimeHome?.reconcileLegacySharedHomeForRetainedPanes()
      logStartupMilestone('startup-service-done', { service: 'daemon-pty-provider' })
    },
    // Restored PTYs need live ORCA_AGENT_HOOK_* endpoint state before reconnecting.
    startAgentHookServer: async () => {
      const settings = state.store?.getSettings()
      logStartupMilestone('startup-service-start', { service: 'agent-hook-server' })
      // #11217: IDS resets of loopback POSTs otherwise silently stale all agent status; log/track transport interference.
      agentHookServer.setTransportInterferenceListener((report) => {
        track('agent_hook_transport_blocked', { count: report.count })
      })
      await agentHookServer.start({
        statusHooksEnabled: isAgentStatusHooksEnabled(settings),
        env: app.isPackaged ? 'production' : 'development',
        // Hooks read this file at invocation to reach the new process after restart; namespace dev worktrees sharing orca-dev.
        userDataPath: app.getPath('userData'),
        endpointNamespace: state.devAgentHookEndpointNamespace
      })
      logStartupMilestone('startup-service-done', { service: 'agent-hook-server' })
    },
    onDaemonError: (error) => {
      // Daemon failure silently loses persistence via local PTY fallback; retain fleet-level diagnostics.
      const reason = error instanceof Error ? error.message : String(error)
      console.error(
        `[daemon] STARTUP FAILED — falling back to local PTYs; terminals will not persist across quit. Reason: ${reason}`
      )
      track('daemon_start_failed', classifyError(error))
    },
    onAgentHookServerError: (error) => {
      // Hook status enriches the sidebar; loopback receiver failure must not block startup.
      console.error('[agent-hooks] Failed to start local hook server:', error)
    }
  })
  void startupServices.firstWindowReady.then(() =>
    logStartupMilestone('first-window-startup-services-ready')
  )
  void startupServices.localPtyReady.then(() => {
    logStartupMilestone('local-pty-startup-ready')
    void sweepRestoredStatusesAgainstLocalPtys().catch((error) =>
      console.warn('[agent-hooks] restored-status dead-terminal sweep failed:', error)
    )
  })
  return startupServices
}

export function bindTerminalRuntimeStartupServices(
  services: Promise<WindowsDesktopStartupServices>
): void {
  if (process.platform === 'darwin' && !state.isServeMode) {
    installProviderProcessHost(
      async () => {
        await state.localPtyProviderStartupReady
        const primary = getProviderProcessHostClient()
        if (!primary) {
          return null
        }
        let identity = primary.getDaemonIdentity()
        if (identity === null) {
          const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
          if (lastIdentity !== null && !lastIdentity.providerSpawn) {
            return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
          }
          identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
          if (identity === null && lastIdentity?.providerSpawn) {
            return primary
          }
        }
        if (identity?.providerSpawn) {
          return primary
        }
        return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
      },
      (verdict) => {
        void reportDaemonPtyCwdVerdict({
          ...verdict,
          pidPath: getDaemonEndpointFacts()?.pidPath ?? null
        })
      }
    )
  }
  if (process.platform === 'linux' && !state.isServeMode) {
    // Agents this app launches itself join an unbound slice once the daemon's terminal slice exists.
    installProviderOwnerScope((file, args, env) =>
      wrapProviderOwnerInTerminalScope(file, args, env)
    )
  }
  // Chat agents run under the terminal daemon so they outlive a restart.
  if (!state.isServeMode) {
    installProviderRelayRoute({
      current: async () => {
        await state.localPtyProviderStartupReady
        const primary = getProviderRelayHostClient()
        if (!primary) {
          return null
        }
        let identity = primary.getDaemonIdentity()
        if (identity === null) {
          const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
          if (lastIdentity !== null && !lastIdentity.providerRelay) {
            return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
          }
          identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
          if (identity === null && lastIdentity?.providerRelay) {
            return primary
          }
        }
        if (identity?.providerRelay) {
          return primary
        }
        return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
      },
      all: async () => {
        await state.localPtyProviderStartupReady
        // Preserve disconnected clients (reconnecting adapters and newer-protocol daemons) so liveness can connect them.
        const clients = getProviderRelayHostClients().filter((client) => {
          const identity = client.getDaemonIdentity()
          return identity === null || identity.providerRelay === true
        })
        const lazyClients = await adoptExistingLazyRelayClients(
          getDaemonEndpointFacts()?.runtimeDir ?? null
        )
        return [...lazyClients.filter((client) => !clients.includes(client)), ...clients]
      },
      appVersion: app.getVersion(),
      idleStopMs: () => nativeChatIdleStopMs(state.store?.getSettings()),
      heldByNewerOrca: (instance) => newerDaemonUnreachable(instance)
    })
    // Bots' tool grants kept by the daemon for agents that outlive the app; deleted bots' are dropped.
    configureKeptToolGrants({ bots: () => state.store?.getBots() ?? null })
  }
  state.firstWindowStartupServicesReady = services.then((value) => value.firstWindowReady)
  state.localPtyStartupReady = services.then((value) => value.localPtyReady)
  state.localPtyProviderStartupReady = services.then((value) => value.localPtyProviderReady)
}
