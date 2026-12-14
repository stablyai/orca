import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import { normalizeTerminalTitle } from '../../shared/agent-status/title/agent-title-status'
import {
  getSyntheticAgentTitleProfile,
  shouldDriveSyntheticAgentTitleFromHook
} from '../../shared/agent-status/title/synthetic-agent-title'
import {
  configureAiVaultSessionSources,
  folderWorkspacePathsFromList
} from '../ai-vault/discovery/ai-vault-session-sources-registry'
import { configureRemoteAiVaultSessionDelete } from '../ai-vault/deletion/ai-vault-remote-delete-registry'
import { setMigrationUnsupportedPtyListener } from '../agent-hooks/observations/migration-unsupported-pty-state'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  buildAgentStatusWindowPush,
  type AgentAwakeLeaseHostMessage
} from '../agent-hooks/window/agent-status-window-push'
import {
  ownerWindowHearsMigrationNotice,
  ownerWindowShowsAgentPane
} from '../agent-hooks/window/owner-window-agent-status'
import {
  registerAgentHookHandlers,
  type AgentHookIpcRegistrar
} from '../ipc/agent-hooks/agent-hooks'
import { getPtyIdForPaneKey } from '../ipc/pty/pane/key-state'
import type { Store } from '../persistence/loading-store/store'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'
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

/** Drive semantic synthetic terminal titles in backend where `getPtyIdForPaneKey` and `runtime` live. */
function syncBackendSyntheticTitle(
  runtime: OrcaRuntimeService,
  paneKey: string,
  agentType: string | undefined,
  state: Parameters<typeof shouldDriveSyntheticAgentTitleFromHook>[1]
): void {
  const profile = getSyntheticAgentTitleProfile(agentType)
  const ptyId = profile ? getPtyIdForPaneKey(paneKey) : undefined
  if (!profile || !ptyId) {
    return
  }
  if (shouldDriveSyntheticAgentTitleFromHook(agentType, state)) {
    const label =
      state === 'working'
        ? `⠋ ${profile.workingLabel}`
        : state === 'blocked' || state === 'waiting'
          ? profile.permissionLabel
          : profile.idleLabel
    runtime.ingestSyntheticTitleFrame(ptyId, `\x1b]0;${label}\x07`)
  } else if (state === 'working' && profile.synthesizeTerminalTitle !== false) {
    const title = runtime.getTrackedPtyTitle(ptyId)
    if (
      title &&
      [profile.idleLabel, profile.permissionLabel].some((l) => normalizeTerminalTitle(l) === title)
    ) {
      runtime.ingestSyntheticTitleFrame(ptyId, `\x1b]0;⠋ ${profile.workingLabel}\x07`)
    }
  }
}

/** Installs desktop status/clear/migration/awake-lease push bridges on backend's `agentHookServer`. */
export function installBackendAgentStatusPublisher(opts: {
  runtime: OrcaRuntimeService
  agentHookServer: AgentHookServer
  hostSend: RegisterBackendCoreIpcOptions['hostSend']
  registerCleanup: (cleanup: BackendServiceCleanup) => void
}): void {
  const { runtime, agentHookServer, hostSend, registerCleanup } = opts
  let disposed = false
  // Serialize pushes on one FIFO chain so bursts/startup replay use <= 1 runtime-ipc credit and never drop frames.
  let sendTail: Promise<void> = Promise.resolve()
  const enqueueHostSend = (channel: BackendCoreIpcHostSendChannel, args: unknown[]): void => {
    sendTail = sendTail.then(async () => {
      if (!disposed) {
        await hostSend(null, channel, args)
      }
    })
  }
  agentHookServer.setListener((row) => {
    if (!row.providerSessionOnly && !row.structuredHost) {
      syncBackendSyntheticTitle(runtime, row.paneKey, row.payload.agentType, row.payload.state)
    }
    const push = buildAgentStatusWindowPush(row, runtime)
    if (push) {
      enqueueHostSend('agentStatus:set', [push])
    }
  })
  agentHookServer.setPaneStatusClearListener((clear) => {
    if ('paneKey' in clear && !ownerWindowShowsAgentPane(runtime, clear)) {
      return
    }
    enqueueHostSend('agentStatus:clear', [clear])
  })
  setMigrationUnsupportedPtyListener((event) => {
    const allowed =
      event.type === 'set'
        ? ownerWindowHearsMigrationNotice(runtime, event.entry)
        : ownerWindowShowsAgentPane(runtime, { ptyId: event.ptyId })
    if (!allowed) {
      return
    }
    enqueueHostSend(
      event.type === 'set'
        ? 'agentStatus:migrationUnsupported'
        : 'agentStatus:migrationUnsupportedClear',
      [event.type === 'set' ? event.entry : { ptyId: event.ptyId }]
    )
  })
  const unsubscribeAwake = bindAgentAwakeToHookStatus(agentHookServer, {
    updateStatus: (paneKey, status) =>
      enqueueHostSend('agentStatus:awakeLease', [
        {
          op: 'update',
          paneKey,
          ...(status !== undefined && { status })
        } satisfies AgentAwakeLeaseHostMessage
      ]),
    observeStatusFreshness: (status) =>
      enqueueHostSend('agentStatus:awakeLease', [
        { op: 'freshness', status } satisfies AgentAwakeLeaseHostMessage
      ])
  })
  registerCleanup(() => {
    disposed = true
    unsubscribeAwake()
    agentHookServer.setListener(null)
    agentHookServer.setPaneStatusClearListener(null)
    setMigrationUnsupportedPtyListener(null)
  })
}

/** Registers Row 7a IPC groups (stats, automations, worktree hooks, AI Vault, agentStatus) in the desktop backend. */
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
  registrar.handle('stats:summary', () => services.stats.getSummary())
  registerAgentHookHandlers(registrar, runtime, { getPtyIdForPaneKey })
  let listVerdictsSenderId: number | null = null
  registrar.removeAllListeners?.('agentStatus:listVerdicts')
  registrar.on('agentStatus:listVerdicts', (event, update: AgentListVerdictUpdate | null) => {
    listVerdictsSenderId = update === null ? null : (event?.sender?.id ?? listVerdictsSenderId)
    runtime.applyAgentListUpdate(update)
  })
  onSenderCleanupRegistered?.((senderId) => {
    if (listVerdictsSenderId === senderId) {
      listVerdictsSenderId = null
      runtime.setAgentListPublication(null)
    }
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('automations:'), async (ipc) => {
    const { registerAutomationHandlers } = await import('../ipc/automations')
    registerAutomationHandlers(store, services.automations, ipc)
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('hooks:'), async (ipc) => {
    const [check, inspect, files] = await Promise.all([
      import('../ipc/hooks/register-worktree-hook-check-handler'),
      import('../ipc/hooks/register-worktree-hook-inspection-handler'),
      import('../ipc/hooks/register-worktree-hook-file-handlers')
    ])
    check.registerWorktreeHookCheckHandler({ store, runtime }, ipc)
    inspect.registerWorktreeHookInspectionHandler({ store }, ipc)
    // Main owns the WSL distro retry watcher so backend restarts never drop a pending retry.
    files.registerWorktreeHookFileHandlers({ store }, ipc)
  })
  const getFolderWorkspacePathsById = () =>
    folderWorkspacePathsFromList(store.getFolderWorkspaces())
  const removePath = (removal: { path: string }): Promise<void> => hostTrash(removal.path)
  const ensureStructuredSessionOwnership = async (): Promise<void> => {
    const mod =
      await import('../runtime/agent-session/installation/structured-agent-session-host-refusal')
    return mod.ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    )
  }
  configureAiVaultSessionSources({
    getAdditionalCodexHomePaths: services.getAdditionalCodexHomePaths,
    getFolderWorkspacePathsById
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
