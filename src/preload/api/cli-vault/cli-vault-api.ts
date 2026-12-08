import type {
  CliVaultAuditRecord,
  CliVaultEntry,
  CliVaultImportInput,
  CliVaultProviderId,
  CliVaultSaveResult,
  CliVaultStatus,
  CliVaultStoreResult,
  CliVaultUpdateInput
} from '../../../shared/cli-vault/cli-vault-types'
import type { AgentSecretApprovalRequest } from '../../../shared/agent-secrets/agent-secret-approval-types'
import type { AgentSecretSandboxStatus } from '../../../shared/agent-secrets/agent-secret-sandbox'
import type { AgentSecretShieldConfig } from '../../../shared/agent-secrets/file-protection-rules'
import type { VaultScope } from '../../../shared/agent-secrets/vault-scope'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '../../../shared/project/secrets/project-secret-types'

export type GlobalSecretsSnapshot = {
  envVars: Record<string, string>
  secretDeclarations: ProjectSecretDeclaration[]
  bindings: ProjectSecretBindingSummary[]
}

export type PickDotenvFileResult =
  | { canceled: true }
  | { canceled: false; filePath: string; folderPath: string; content: string }

export type CliVaultApi = {
  getStatus: () => Promise<CliVaultStatus>
  getShieldStatus: () => Promise<AgentSecretSandboxStatus>
  setShieldEnabled: (args: { enabled: boolean }) => Promise<AgentSecretSandboxStatus>
  updateShieldConfig: (patch: Partial<AgentSecretShieldConfig>) => Promise<AgentSecretSandboxStatus>
  listPendingApprovals: () => Promise<AgentSecretApprovalRequest[]>
  respondApproval: (args: { id: string; allowed: boolean }) => Promise<boolean>
  onSecretApprovalRequest: (cb: (request: AgentSecretApprovalRequest) => void) => () => void
  onSecretApprovalResolved: (cb: (payload: { id: string }) => void) => () => void
  pickDotenvFile: () => Promise<PickDotenvFileResult>
  list: () => Promise<CliVaultStoreResult<CliVaultEntry[]>>
  importFromHost: (args: CliVaultImportInput) => Promise<CliVaultSaveResult>
  signIn: (args: {
    name: string
    provider: CliVaultProviderId
    accountLabel?: string
    defaultArgs?: string[]
    accessMode?: CliVaultEntry['accessMode']
    dailyLimit?: number | null
    scope?: VaultScope
  }) => Promise<CliVaultSaveResult>
  update: (args: CliVaultUpdateInput) => Promise<CliVaultSaveResult>
  resyncFromHost: (args: {
    id: string
    removeSourceAfterImport?: boolean
  }) => Promise<CliVaultSaveResult>
  delete: (args: { id: string }) => Promise<CliVaultStoreResult<true>>
  listAudit: (args: { entryId?: string }) => Promise<CliVaultAuditRecord[] | null>
  getGlobalSecrets: () => Promise<GlobalSecretsSnapshot>
  saveGlobalEnvVars: (args: { envVars: Record<string, string> }) => Promise<boolean>
  saveGlobalSecretDeclarations: (args: {
    declarations: ProjectSecretDeclaration[]
  }) => Promise<boolean>
  setGlobalSecretBinding: (args: {
    name: string
    literalValue: string
  }) => Promise<ProjectSecretBindingSummary | null>
  deleteGlobalSecretBinding: (args: { name: string }) => Promise<boolean>
}
