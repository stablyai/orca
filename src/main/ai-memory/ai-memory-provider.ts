import type {
  AiMemoryExportRequest,
  AiMemoryExportResult,
  AiMemoryImportRequest,
  AiMemoryImportResult,
  AiMemoryMaintenanceAction,
  AiMemoryMaintenanceResult,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemoryProviderConfig,
  AiMemoryProviderDescriptor,
  AiMemoryRemoteProject,
  AiMemorySearchResult,
  AiMemorySetupAction,
  AiMemoryStatus,
  AiMemoryWritePageInput
} from '../../shared/ai-memory/ai-memory-types'

export type AiMemoryProviderSetupResult = {
  ok: boolean
  action: AiMemorySetupAction
  message: string
  output?: string
  detectedConfig?: Partial<AiMemoryProviderConfig>
}

export type DetectedRepoMarker = {
  workspace: string
  project: string
  markerPath: string
}

export type AiMemoryProvider = {
  readonly descriptor: AiMemoryProviderDescriptor

  getDefaultConfig(): Promise<AiMemoryProviderConfig>

  getStatus(config: AiMemoryProviderConfig): Promise<AiMemoryStatus>

  listProjects(config: AiMemoryProviderConfig): Promise<AiMemoryRemoteProject[]>

  createProject(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    repoPath?: string
  ): Promise<AiMemoryRemoteProject>

  detectRepoLink(
    config: AiMemoryProviderConfig,
    repoPath: string
  ): Promise<DetectedRepoMarker | null>

  writeRepoLink(
    config: AiMemoryProviderConfig,
    repoPath: string,
    workspace: string,
    project: string
  ): Promise<string | undefined>

  removeRepoLink(config: AiMemoryProviderConfig, repoPath: string): Promise<void>

  listPages(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string
  ): Promise<AiMemoryPageSummary[]>

  readPage(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    pagePath: string
  ): Promise<AiMemoryPageDetail>

  writePage(
    config: AiMemoryProviderConfig,
    input: AiMemoryWritePageInput
  ): Promise<AiMemoryPageDetail>

  deletePage(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    pagePath: string
  ): Promise<void>

  search(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    query: string,
    limit?: number
  ): Promise<AiMemorySearchResult[]>

  exportMemory(
    config: AiMemoryProviderConfig,
    request: AiMemoryExportRequest
  ): Promise<AiMemoryExportResult>

  importMemory(
    config: AiMemoryProviderConfig,
    request: AiMemoryImportRequest
  ): Promise<AiMemoryImportResult>

  runMaintenance(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    action: AiMemoryMaintenanceAction
  ): Promise<AiMemoryMaintenanceResult>

  runSetup?(
    config: AiMemoryProviderConfig,
    action: AiMemorySetupAction
  ): Promise<AiMemoryProviderSetupResult>
}
