import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import {
  initializeSyntheticTitleRuntime,
  restoreSyntheticTitleQuestion
} from '../startup/main-window/synthetic-title-runtime'
import { resolvePtyHolderWindow } from '../runtime/terminal/pty/pty-window-holder-bridge'
import type { BackendTerminalIpcHost } from './backend-terminal-ipc-host'
import {
  configureAiVaultSessionSources,
  folderWorkspacePathsFromList,
  taskFolderRootsFromStore
} from '../ai-vault/discovery/ai-vault-session-sources-registry'
import { configureRemoteAiVaultSessionDelete } from '../ai-vault/deletion/ai-vault-remote-delete-registry'
import { setMigrationUnsupportedPtyListener } from '../agent-hooks/observations/migration-unsupported-pty-state'
import type { EnrichedAgentHookEventPayload } from '../agent-hooks/server/rows/status-row-types'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildAgentStatusWindowPush } from '../agent-hooks/window/agent-status-window-push'
import {
  ownerWindowHearsMigrationNotice,
  ownerWindowShowsAgentPane
} from '../agent-hooks/window/owner-window-agent-status'
import {
  registerAgentHookHandlers,
  type AgentHookIpcRegistrar
} from '../ipc/agent-hooks/agent-hooks'
import { getPtyIdForPaneKey } from '../pty/pane/key-state'
import type { Store } from '../persistence/loading-store/store'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import { bindTerminalProcessAwakeToRuntime } from '../runtime/terminal/lifecycle/terminal-process-awake-binding'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendCoreHost, BackendExposedCoreServices } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'

const channelsByPrefix = (prefix: string) =>
  BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((c) => c.startsWith(prefix))

export type RegisterBackendCoreIpcOptions = {
  registrar: AgentHookIpcRegistrar
  userDataPath: string
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hasLiveDesktopRenderer: () => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void> | void
  hostTrash: (path: string) => Promise<void>
  onSenderCleanupRegistered?: (cb: (senderId: number) => void) => void
}

export function backendAgentStatusPublisher(
  hostSend: RegisterBackendCoreIpcOptions['hostSend'],
  terminal: Pick<BackendTerminalIpcHost, 'isVisible' | 'getSettings' | 'deliverBell'>
): NonNullable<BackendCoreHost['installDesktopAgentStatusPublisher']> {
  return (agentHookServer, registerCleanup) => {
    // A spooled hook can replace a saved wait before the runtime exists.
    const saved = new Map<string, EnrichedAgentHookEventPayload>()
    const stop = agentHookServer.subscribeStatusHydration(() => {
      saved.clear()
      for (const row of agentHookServer.listUnconfirmedRestoredStatuses()) {
        if (row.payload.state === 'waiting' || row.payload.state === 'blocked') {
          saved.set(row.paneKey, row)
        }
      }
    })
    registerCleanup(stop)
    return (runtime) => {
      stop()
      installBackendAgentStatusPublisher({
        saved,
        runtime,
        agentHookServer,
        hostSend,
        registerCleanup,
        terminal
      })
      saved.clear()
    }
  }
}

/** Installs desktop status/clear/migration/awake-lease push bridges on backend's `agentHookServer`. */
export function installBackendAgentStatusPublisher(opts: {
  saved?: ReadonlyMap<string, EnrichedAgentHookEventPayload>
  terminal: Pick<BackendTerminalIpcHost, 'isVisible' | 'getSettings' | 'deliverBell'>
  runtime: OrcaRuntimeService
  agentHookServer: AgentHookServer
  hostSend: RegisterBackendCoreIpcOptions['hostSend']
  registerCleanup: (cleanup: BackendServiceCleanup) => void
}): void {
  const { runtime, agentHookServer, hostSend, registerCleanup } = opts
  let disposed = false
  let sendTail: Promise<void> = Promise.resolve()
  // A dismissal must not be undone by a status captured before it but still queued.
  const queuedSends = new Set<{ paneKey?: string; dropped?: true }>()
  const enqueue = (channel: BackendCoreIpcHostSendChannel, args: unknown[], paneKey?: string) => {
    const queued: { paneKey?: string; dropped?: true } = { paneKey }
    queuedSends.add(queued)
    sendTail = sendTail.then(async () => {
      queuedSends.delete(queued)
      if (!disposed && !queued.dropped) {
        await hostSend(null, channel, args)
      }
    })
  }
  const stopDrop = agentHookServer.subscribeStatusDrop((paneKey) => {
    queuedSends.forEach((queued) => queued.paneKey === paneKey && (queued.dropped = true))
  })
  registerCleanup(
    initializeSyntheticTitleRuntime(agentHookServer, {
      runtime: () => runtime,
      windowFor: resolvePtyHolderWindow,
      isVisible: opts.terminal.isVisible,
      deliverBell: opts.terminal.deliverBell,
      getSettings: opts.terminal.getSettings
    })
  )
  let replaying = true
  // setListener synchronously replays the current rows, including startup hooks.
  agentHookServer.setListener((row) => {
    if (replaying) {
      restoreSyntheticTitleQuestion(row, opts.saved?.get(row.paneKey))
    }
    const push = buildAgentStatusWindowPush(row, runtime)
    if (push) {
      enqueue('agentStatus:set', [push], row.paneKey)
    }
  })
  replaying = false
  agentHookServer.setPaneStatusClearListener((clear) => {
    if (!('paneKey' in clear) || ownerWindowShowsAgentPane(runtime, clear)) {
      enqueue('agentStatus:clear', [clear])
    }
  })
  setMigrationUnsupportedPtyListener((ev) => {
    const ok =
      ev.type === 'set'
        ? ownerWindowHearsMigrationNotice(runtime, ev.entry)
        : ownerWindowShowsAgentPane(runtime, { ptyId: ev.ptyId })
    if (ok) {
      enqueue(
        ev.type === 'set'
          ? 'agentStatus:migrationUnsupported'
          : 'agentStatus:migrationUnsupportedClear',
        [ev.type === 'set' ? ev.entry : { ptyId: ev.ptyId }]
      )
    }
  })
  const stopAwake = bindAgentAwakeToHookStatus(agentHookServer, {
    updateStatus: (paneKey, status) =>
      enqueue('agentStatus:awakeLease', [
        { op: 'update', paneKey, ...(status !== undefined && { status }) }
      ]),
    observeStatusFreshness: (status) =>
      enqueue('agentStatus:awakeLease', [{ op: 'freshness', status }])
  })
  registerCleanup(() => {
    disposed = true
    stopAwake()
    stopDrop()
    agentHookServer.setListener(null)
    agentHookServer.setPaneStatusClearListener(null)
    setMigrationUnsupportedPtyListener(null)
  })
}

/** Connects backend's local registered terminals to main's AgentAwakeService while enabled. */
export function installBackendTerminalProcessAwake(
  runtime: OrcaRuntimeService,
  registrar: AgentHookIpcRegistrar,
  hostSend: RegisterBackendCoreIpcOptions['hostSend']
): () => void {
  const binding = bindTerminalProcessAwakeToRuntime(runtime, (count) => {
    void hostSend(null, 'terminalProcessAwake:count', [count])
  })
  registrar.removeAllListeners?.('terminalProcessAwake:desktopState')
  registrar.on('terminalProcessAwake:desktopState', (_event, enabled: unknown) => {
    binding.setEnabled(enabled === true)
  })
  return () => {
    registrar.removeAllListeners?.('terminalProcessAwake:desktopState')
    binding.dispose()
  }
}

/** Registers Row 7a IPC groups (automations, worktree hooks, AI Vault, agentStatus) in the desktop backend. */
export function registerBackendCoreIpcHandlers(opts: RegisterBackendCoreIpcOptions): void {
  const {
    registrar,
    userDataPath,
    runtime,
    store,
    services,
    hasLiveDesktopRenderer,
    hostSend,
    hostTrash,
    onSenderCleanupRegistered
  } = opts
  registerAgentHookHandlers(registrar, runtime, {
    getPtyIdForPaneKey,
    restartOffers: runtime.parts.recovery.terminalWorkerRestartOffers
  })
  let listVerdictsSenderId: number | null = null
  registrar.removeAllListeners?.('agentStatus:listVerdicts')
  registrar.on('agentStatus:listVerdicts', (event, update: AgentListVerdictUpdate | null) => {
    listVerdictsSenderId = update === null ? null : (event?.sender?.id ?? listVerdictsSenderId)
    runtime.parts.events.agentList.apply(update)
  })
  onSenderCleanupRegistered?.((senderId) => {
    if (listVerdictsSenderId === senderId) {
      listVerdictsSenderId = null
      runtime.parts.events.agentList.set(null)
    }
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('automations:'), async (ipc) => {
    const { registerAutomationHandlers } = await import('../ipc/automations')
    registerAutomationHandlers(store, services.automations, ipc)
  })
  // Every populated boot calls hooks:check; its own group keeps it off the heavy lazy-workspace chunk.
  registerLazyBackendIpcGroup(registrar, ['hooks:check'], async (ipc) => {
    const check = await import('../ipc/hooks/register-worktree-hook-check-handler')
    check.registerWorktreeHookCheckHandler({ store, runtime }, ipc)
  })
  const hookChannels = channelsByPrefix('hooks:').filter((channel) => channel !== 'hooks:check')
  registerLazyBackendIpcGroup(registrar, hookChannels, async (ipc) => {
    const [inspect, files, { broadcastWhenWslDistroRunning }] = await Promise.all([
      import('../ipc/hooks/register-worktree-hook-inspection-handler'),
      import('../ipc/hooks/register-worktree-hook-file-handlers'),
      import('../ipc/preflight/preflight-wsl-refusal-retry')
    ])
    inspect.registerWorktreeHookInspectionHandler({ store }, ipc)
    files.registerWorktreeHookFileHandlers({ store }, ipc, broadcastWhenWslDistroRunning)
  })
  const getFolderWorkspacePathsById = () =>
    folderWorkspacePathsFromList(store.getFolderWorkspaces())
  const getTaskFolderRootsByWorkspaceId = () => taskFolderRootsFromStore(store)
  const removePath = (removal: { path: string }): Promise<void> => hostTrash(removal.path)
  const ensureStructuredSessionOwnership = async (): Promise<void> => {
    const mod =
      await import('../runtime/agent-session/installation/structured-agent-session-host-refusal')
    return mod.ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
  }
  configureAiVaultSessionSources({
    getAdditionalCodexHomePaths: services.getAdditionalCodexHomePaths,
    getFolderWorkspacePathsById,
    getTaskFolderRootsByWorkspaceId
  })
  configureRemoteAiVaultSessionDelete({ removePath })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('aiVault:'), async (ipc) => {
    const [vault, search, del, scanner, searchCall] = await Promise.all([
      import('../ipc/ai-vault/ai-vault'),
      import('../ipc/ai-vault/ai-vault-search'),
      import('../ipc/ai-vault/ai-vault-delete'),
      import('../ai-vault/runtime-hosts/runtime-session-scanner'),
      import('../ai-vault/runtime-hosts/runtime-session-search-call')
    ])
    search.registerAiVaultSearchHandlers(
      {
        callRuntimeSearch: (envId, method, params) =>
          searchCall.callRuntimeSessionSearch(userDataPath, envId, method, params),
        ensureStructuredSessionOwnership
      },
      ipc
    )
    vault.registerAiVaultHandlers(
      {
        getUserDataPath: () => userDataPath,
        removePath,
        broadcastScanProgress: (update) => {
          if (hasLiveDesktopRenderer()) {
            hostSend(null, 'aiVault:scanProgress', [update])
          }
        },
        broadcastScanPartialSessions: (update) => {
          if (hasLiveDesktopRenderer()) {
            hostSend(null, 'aiVault:scanPartialSessions', [update])
          }
        },
        ensureStructuredSessionOwnership,
        getAdditionalCodexHomePaths: services.getAdditionalCodexHomePaths,
        getFolderWorkspacePathsById,
        getTaskFolderRootsByWorkspaceId,
        prepareSessionResume: (args) => runtime.prepareAiVaultSessionResume(args),
        getActiveRuntimeAiVaultHostInfos: () =>
          scanner.getSavedRuntimeAiVaultHostInfos(userDataPath),
        scanRuntimeAiVaultSessions: (envId, args, scanOptions) =>
          scanner.scanRuntimeAiVaultSessions(userDataPath, envId, args, scanOptions),
        resolveRuntimeAiVaultSessionTitles: (envId, args) =>
          scanner.resolveRuntimeAiVaultSessionTitles(userDataPath, envId, args),
        prepareRuntimeSessionResume: (envId, args) =>
          scanner.prepareRuntimeAiVaultSessionResume(userDataPath, envId, args)
      },
      ipc
    )
    del.configureRuntimeAiVaultSessionDelete((envId, args) =>
      scanner.deleteRuntimeAiVaultSession(userDataPath, envId, args)
    )
  })
}
