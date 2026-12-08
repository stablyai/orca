import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import {
  configureAiVaultSessionSources,
  folderWorkspacePathsFromList
} from '../ai-vault/discovery/ai-vault-session-sources-registry'
import { configureRemoteAiVaultSessionDelete } from '../ai-vault/deletion/ai-vault-remote-delete-registry'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'

const channelsByPrefix = (prefix: string) =>
  BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((c) => c.startsWith(prefix))

export type RegisterBackendCoreIpcOptions = {
  registrar: IpcHandleRegistrar
  userDataPath: string
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hasLiveDesktopRenderer: () => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => void
  hostTrash: (path: string) => Promise<void>
}

/** Registers Row 7a IPC groups (stats, automations, worktree hooks, AI Vault) in the desktop backend. */
export function registerBackendCoreIpcHandlers(opts: RegisterBackendCoreIpcOptions): void {
  const {
    registrar,
    userDataPath,
    runtime,
    store,
    services,
    hasLiveDesktopRenderer,
    hostSend,
    hostTrash
  } = opts
  registrar.handle('stats:summary', () => services.stats.getSummary())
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
        resolveChatForkTerminalLaunchRuntime: ({ workspaceId, agent }) =>
          runtime.resolveStructuredChatCliForkLaunchRuntime(workspaceId, agent, {
            desktopPlainFolderSpawn: true
          }),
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
