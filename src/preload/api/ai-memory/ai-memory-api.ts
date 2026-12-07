import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryExportRequest,
  AiMemoryExportResult,
  AiMemoryImportRequest,
  AiMemoryImportResult,
  AiMemoryMaintenanceAction,
  AiMemoryMaintenanceResult,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemoryProviderConfig,
  AiMemoryProviderId,
  AiMemoryRemoteProject,
  AiMemorySearchResult,
  AiMemorySetupAction,
  AiMemorySetupResult,
  AiMemoryStatus,
  AiMemoryWritePageInput
} from '../../../shared/ai-memory/ai-memory-types'

export type AiMemoryPickPathOptions = {
  mode: 'open-file' | 'open-directory' | 'save-file'
  title?: string
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

export type AiMemoryApi = {
  getBootstrapSnapshot: () => Promise<AiMemoryBootstrapSnapshot>
  updateConfig: (patch: {
    activeProviderId?: AiMemoryProviderId
    providerId?: AiMemoryProviderId
    providerConfig?: Partial<AiMemoryProviderConfig>
  }) => Promise<AiMemoryBootstrapSnapshot>
  getStatus: (input?: {
    providerConfig?: Partial<AiMemoryProviderConfig>
  }) => Promise<AiMemoryStatus>
  listProjects: () => Promise<AiMemoryRemoteProject[]>
  createProject: (input: {
    workspace: string
    project: string
    repoPath?: string
  }) => Promise<AiMemoryRemoteProject>
  linkRepo: (input: {
    repoId: string
    repoPath: string
    repoName: string
    workspace: string
    project: string
    writeMarkerFile?: boolean
  }) => Promise<AiMemoryBootstrapSnapshot>
  unlinkRepo: (input: {
    repoId: string
    repoPath: string
    removeMarkerFile?: boolean
  }) => Promise<AiMemoryBootstrapSnapshot>
  listPages: (input: { workspace: string; project: string }) => Promise<AiMemoryPageSummary[]>
  readPage: (input: {
    workspace: string
    project: string
    path: string
  }) => Promise<AiMemoryPageDetail>
  writePage: (input: AiMemoryWritePageInput) => Promise<AiMemoryPageDetail>
  deletePage: (input: { workspace: string; project: string; path: string }) => Promise<void>
  search: (input: {
    workspace: string
    project: string
    query: string
    limit?: number
  }) => Promise<AiMemorySearchResult[]>
  exportMemory: (input: AiMemoryExportRequest) => Promise<AiMemoryExportResult>
  importMemory: (input: AiMemoryImportRequest) => Promise<AiMemoryImportResult>
  runMaintenance: (input: {
    workspace: string
    project: string
    action: AiMemoryMaintenanceAction
  }) => Promise<AiMemoryMaintenanceResult>
  runSetup: (input: { action: AiMemorySetupAction }) => Promise<AiMemorySetupResult>
  pickPath: (input: AiMemoryPickPathOptions) => Promise<string | null>
}
