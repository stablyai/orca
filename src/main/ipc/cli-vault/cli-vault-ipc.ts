import { ipcMain } from 'electron'
import {
  setShieldCustomHomeSubpathsProvider,
  syncAgentSecretShieldRuntimeSync
} from '../../cli-vault/agent-secret-shield-runtime'
import { setCliVaultAgentHostLoader } from '../../cli-vault/cli-vault-agent-host'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

export const CLI_VAULT_IPC_CHANNELS = [
  'cliVault:getStatus',
  'cliVault:getShieldStatus',
  'cliVault:setShieldEnabled',
  'cliVault:updateShieldConfig',
  'cliVault:listPendingApprovals',
  'cliVault:respondApproval',
  'cliVault:pickDotenvFile',
  'cliVault:list',
  'cliVault:importFromHost',
  'cliVault:signIn',
  'cliVault:update',
  'cliVault:resyncFromHost',
  'cliVault:delete',
  'cliVault:listAudit',
  'cliVault:getGlobalSecrets',
  'cliVault:saveGlobalEnvVars',
  'cliVault:saveGlobalSecretDeclarations',
  'cliVault:setGlobalSecretBinding',
  'cliVault:deleteGlobalSecretBinding'
] as const

async function loadLiveCliVaultHost() {
  const [
    { refreshAgentSecretShieldRuntime },
    { apiKeysDirectory },
    { getBrowserPasswordVaultProfileDirectory },
    { cliVaultDirectory },
    { defaultCliVaultRunnerDeps, listCliProfilesForAgent, runCliProfileForAgent },
    { listProjectSecretsForAgent, runWithProjectSecretsForAgent }
  ] = await Promise.all([
    import('../../cli-vault/agent-secret-shield-runtime'),
    import('../../api-keys/api-key-store'),
    import('../../browser-passwords/browser-password-vault-directory'),
    import('../../cli-vault/cli-vault-store'),
    import('../../cli-vault/cli-vault-runner'),
    import('../../cli-vault/project-secrets-agent-runner')
  ])
  const vaultDirs = (): string[] => {
    const dirs: string[] = []
    try {
      dirs.push(cliVaultDirectory(), apiKeysDirectory())
      const profileDir = getBrowserPasswordVaultProfileDirectory()
      if (profileDir) {
        dirs.push(profileDir)
      }
    } catch {
      // Ignore before app userData is ready.
    }
    return dirs
  }
  return {
    listProfiles: (caller: Parameters<typeof listCliProfilesForAgent>[1]) =>
      listCliProfilesForAgent(defaultCliVaultRunnerDeps(), caller),
    runProfile: (
      caller: Parameters<typeof runCliProfileForAgent>[1],
      input: Parameters<typeof runCliProfileForAgent>[2]
    ) => runCliProfileForAgent(defaultCliVaultRunnerDeps(), caller, input),
    shieldStatus: () => refreshAgentSecretShieldRuntime(vaultDirs()),
    listProjectSecrets: listProjectSecretsForAgent,
    runProjectSecrets: runWithProjectSecretsForAgent
  }
}

/** Settings > CLI vault. Handlers load lazily on first invoke and install the desktop vault host. */
export function registerLazyCliVaultHandlers(): void {
  setCliVaultAgentHostLoader(loadLiveCliVaultHost)
  // Hydrate saved Shield policy synchronously so early provider spawns never bypass an enabled Shield.
  syncAgentSecretShieldRuntimeSync({ probeBackend: process.platform !== 'win32' })
  void Promise.all([
    import('../../cli-vault/agent-secret-shield-runtime'),
    import('../../cli-vault/cli-vault-store'),
    import('../../api-keys/api-key-store'),
    import('../../browser-passwords/browser-password-vault-directory')
  ])
    .then(
      ([
        { refreshAgentSecretShieldRuntime },
        { cliVaultDirectory, cliVaultStore },
        { apiKeysDirectory },
        { getBrowserPasswordVaultProfileDirectory }
      ]) => {
        setShieldCustomHomeSubpathsProvider(async () => {
          const listed = await cliVaultStore().list()
          if (!listed.ok) {
            throw new Error('Could not list CLI vault profiles for Shield custom paths.')
          }
          return listed.value
            .map((e) => (e.provider === 'custom' ? e.customConfig?.nativePath.trim() : undefined))
            .filter((p): p is string => Boolean(p))
        })
        const dirs: string[] = []
        try {
          dirs.push(cliVaultDirectory(), apiKeysDirectory())
          const profileDir = getBrowserPasswordVaultProfileDirectory()
          if (profileDir) {
            dirs.push(profileDir)
          }
        } catch {
          // Ignore before app userData is ready.
        }
        return refreshAgentSecretShieldRuntime(dirs)
      }
    )
    .catch(() => {})
  for (const channel of CLI_VAULT_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(CLI_VAULT_IPC_CHANNELS, async (ipc) => {
    const [
      { registerCliVaultIpcHandlers },
      { registerGlobalSecretsIpcHandlers },
      { registerSecretApprovalIpcHandlers }
    ] = await Promise.all([
      import('./cli-vault-ipc-handlers'),
      import('./global-secrets-ipc-handlers'),
      import('./secret-approval-ipc-handlers')
    ])
    registerCliVaultIpcHandlers(ipc)
    registerGlobalSecretsIpcHandlers(ipc)
    registerSecretApprovalIpcHandlers(ipc)
  })
}
