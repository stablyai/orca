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

const BACKEND_AUTOMATION_CHANNELS = BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((c) =>
  c.startsWith('automations:')
)
const BACKEND_AI_VAULT_CHANNELS = BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((c) =>
  c.startsWith('aiVault:')
)

export type RegisterBackendCoreIpcOptions = {
  registrar: IpcHandleRegistrar
  userDataPath: string
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => void
  hostTrash: (path: string) => Promise<void>
}

/** Registers Row 7a IPC groups (stats, automations, worktree hooks, AI Vault) in the desktop backend. */
export function registerBackendCoreIpcHandlers(options: RegisterBackendCoreIpcOptions): void {
  const { registrar, userDataPath, runtime, store, services, hostSend, hostTrash } = options

  registrar.handle('stats:summary', () => services.stats.getSummary())

  registerLazyBackendIpcGroup(registrar, BACKEND_AUTOMATION_CHANNELS, async (ipc) => {
    const { registerAutomationHandlers } = await import('../ipc/automations')
    registerAutomationHandlers(store, services.automations, ipc)
  })

  registerLazyBackendIpcGroup(registrar, ['hooks:check'], async (ipc) => {
    const { registerWorktreeHookCheckHandler } =
      await import('../ipc/hooks/register-worktree-hook-check-handler')
    registerWorktreeHookCheckHandler({ store, runtime }, ipc)
  })

  registerLazyBackendIpcGroup(registrar, ['hooks:inspectSetupScriptImports'], async (ipc) => {
    const { registerWorktreeHookInspectionHandler } =
      await import('../ipc/hooks/register-worktree-hook-inspection-handler')
    registerWorktreeHookInspectionHandler({ store }, ipc)
  })

  registerLazyBackendIpcGroup(
    registrar,
    ['hooks:readIssueCommand', 'hooks:writeIssueCommand'],
    async (ipc) => {
      const [{ registerWorktreeHookFileHandlers }, { deferUntilWslDistroRunning }] =
        await Promise.all([
          import('../ipc/hooks/register-worktree-hook-file-handlers'),
          import('../wsl/discovery/wsl-background-distro-gate')
        ])
      registerWorktreeHookFileHandlers({ store }, ipc, (distro, key) => {
        deferUntilWslDistroRunning(distro, key, () =>
          hostSend(null, 'preflight:wslDistroRunning', [distro])
        )
      })
    }
  )

  const getFolderWorkspacePathsById = () =>
    folderWorkspacePathsFromList(store.getFolderWorkspaces())
  const removePath = (removal: { path: string }): Promise<void> => hostTrash(removal.path)
  const ensureStructuredSessionOwnership = async (): Promise<void> => {
    const { ensurePersistedStructuredAgentSessionHostUnlessRefused } =
      await import('../runtime/agent-session/installation/structured-agent-session-host-refusal')
    return ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.ensureStructuredAgentSessionHost()
    )
  }

  configureAiVaultSessionSources({
    getAdditionalCodexHomePaths: services.getAdditionalCodexHomePaths,
    getFolderWorkspacePathsById
  })
  configureRemoteAiVaultSessionDelete({ removePath })

  registerLazyBackendIpcGroup(registrar, BACKEND_AI_VAULT_CHANNELS, async (ipc) => {
    const [
      { registerAiVaultHandlers },
      { registerAiVaultSearchHandlers },
      { configureRuntimeAiVaultSessionDelete },
      runtimeScanner,
      { callRuntimeSessionSearch }
    ] = await Promise.all([
      import('../ipc/ai-vault/ai-vault'),
      import('../ipc/ai-vault/ai-vault-search'),
      import('../ipc/ai-vault/ai-vault-delete'),
      import('../ai-vault/runtime-hosts/runtime-session-scanner'),
      import('../ai-vault/runtime-hosts/runtime-session-search-call')
    ])

    registerAiVaultSearchHandlers(
      {
        callRuntimeSearch: (envId, method, params) =>
          callRuntimeSessionSearch(userDataPath, envId, method, params),
        ensureStructuredSessionOwnership
      },
      ipc
    )
    registerAiVaultHandlers(
      {
        getUserDataPath: () => userDataPath,
        removePath,
        broadcastScanProgress: (update) => hostSend(null, 'aiVault:scanProgress', [update]),
        ensureStructuredSessionOwnership,
        getAdditionalCodexHomePaths: services.getAdditionalCodexHomePaths,
        getFolderWorkspacePathsById,
        prepareSessionResume: (args) => runtime.prepareAiVaultSessionResume(args),
        getActiveRuntimeAiVaultHostInfos: () =>
          runtimeScanner.getSavedRuntimeAiVaultHostInfos(userDataPath),
        scanRuntimeAiVaultSessions: (envId, args, scanOptions) =>
          runtimeScanner.scanRuntimeAiVaultSessions(userDataPath, envId, args, scanOptions),
        resolveRuntimeAiVaultSessionTitles: (envId, args) =>
          runtimeScanner.resolveRuntimeAiVaultSessionTitles(userDataPath, envId, args),
        prepareRuntimeSessionResume: (envId, args) =>
          runtimeScanner.prepareRuntimeAiVaultSessionResume(userDataPath, envId, args)
      },
      ipc
    )
    configureRuntimeAiVaultSessionDelete((envId, args) =>
      runtimeScanner.deleteRuntimeAiVaultSession(userDataPath, envId, args)
    )
  })
}
