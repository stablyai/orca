import type {
  AiMemoryBootstrapSnapshot,
  AiMemoryExportRequest,
  AiMemoryExportResult,
  AiMemoryGlobalConfig,
  AiMemoryImportRequest,
  AiMemoryImportResult,
  AiMemoryLinkedRepoView,
  AiMemoryMaintenanceAction,
  AiMemoryMaintenanceResult,
  AiMemoryPageDetail,
  AiMemoryPageSummary,
  AiMemoryProjectLink,
  AiMemoryProviderConfig,
  AiMemoryProviderId,
  AiMemoryRemoteProject,
  AiMemorySearchResult,
  AiMemorySetupAction,
  AiMemorySetupResult,
  AiMemoryStatus,
  AiMemoryWritePageInput
} from '../../shared/ai-memory/ai-memory-types'
import { type AiMemoryConfigStore, getSharedAiMemoryConfigStore } from './ai-memory-config-store'
import { resolveAutoMatchedProject } from './ai-memory-auto-link'
import type { AiMemoryProvider } from './ai-memory-provider'
import { getAiMemoryProvider, listAiMemoryProviders } from './ai-memory-provider-registry'
import { expandMultiRootFolders, type OrcaKnownRepo } from './ai-memory-repo-discovery'

export type { OrcaKnownRepo }

export class AiMemoryService {
  private readonly configStore: AiMemoryConfigStore
  private readonly getKnownRepos: () => OrcaKnownRepo[]

  constructor(userDataPath: string, getKnownRepos: () => OrcaKnownRepo[]) {
    this.configStore = getSharedAiMemoryConfigStore(userDataPath)
    this.getKnownRepos = getKnownRepos
  }

  private async resolveActive(): Promise<{
    config: AiMemoryGlobalConfig
    provider: AiMemoryProvider
    providerConfig: AiMemoryProviderConfig
  }> {
    const config = await this.configStore.load()
    const provider = getAiMemoryProvider(config.activeProviderId)
    const providerConfig =
      config.providers[config.activeProviderId] ?? (await provider.getDefaultConfig())
    return { config, provider, providerConfig }
  }

  async getBootstrapSnapshot(): Promise<AiMemoryBootstrapSnapshot> {
    const { config, provider, providerConfig } = await this.resolveActive()
    const providers = listAiMemoryProviders()
    const status = await provider.getStatus(providerConfig)
    let projects: AiMemoryRemoteProject[] = []
    if (status.running) {
      try {
        projects = await provider.listProjects(providerConfig)
      } catch {
        projects = []
      }
    }
    const linkedRepos = await this.buildLinkedRepos(config, provider, providerConfig, projects)
    return { config, providers, status, projects, linkedRepos }
  }

  private async buildLinkedRepos(
    config: AiMemoryGlobalConfig,
    provider: AiMemoryProvider,
    providerConfig: AiMemoryProviderConfig,
    projects: AiMemoryRemoteProject[]
  ): Promise<AiMemoryLinkedRepoView[]> {
    const repos = await expandMultiRootFolders(this.getKnownRepos())
    return Promise.all(
      repos.map(async (repo) => {
        const detectedMarker = await provider.detectRepoLink(providerConfig, repo.path)
        const rawSavedLink = config.projectLinks[repo.id]
        const savedLink =
          rawSavedLink?.providerId === config.activeProviderId
            ? { ...rawSavedLink, source: 'manual' as const }
            : null
        const explicitlyUnlinked = config.unlinkedRepoIds?.includes(repo.id) ?? false

        let effectiveLink: AiMemoryProjectLink | null = savedLink
        if (!effectiveLink && !explicitlyUnlinked && detectedMarker) {
          effectiveLink = {
            repoId: repo.id,
            repoPath: repo.path,
            repoName: repo.name,
            providerId: config.activeProviderId,
            workspace: detectedMarker.workspace,
            project: detectedMarker.project,
            markerPath: detectedMarker.markerPath,
            source: 'marker',
            linkedAt: new Date().toISOString()
          }
        }
        if (!effectiveLink && !explicitlyUnlinked && projects.length > 0) {
          const autoMatched = await resolveAutoMatchedProject(
            repo.path,
            projects,
            providerConfig.defaultWorkspace
          )
          if (autoMatched) {
            effectiveLink = {
              repoId: repo.id,
              repoPath: repo.path,
              repoName: repo.name,
              providerId: config.activeProviderId,
              workspace: autoMatched.workspace,
              project: autoMatched.project,
              source: 'auto',
              linkedAt: new Date().toISOString()
            }
          }
        }

        return {
          repoId: repo.id,
          repoName: repo.name,
          repoPath: repo.path,
          isFolderWorkspace: repo.isFolderWorkspace,
          projectGroupId: repo.projectGroupId ?? null,
          projectGroupName: repo.projectGroupName ?? null,
          link: effectiveLink,
          detectedMarker
        }
      })
    )
  }

  async updateConfig(patch: {
    activeProviderId?: AiMemoryProviderId
    providerId?: AiMemoryProviderId
    providerConfig?: Partial<AiMemoryProviderConfig>
  }): Promise<AiMemoryBootstrapSnapshot> {
    await this.configStore.updateConfig(patch)
    return this.getBootstrapSnapshot()
  }

  async getStatus(overrideConfig?: Partial<AiMemoryProviderConfig>): Promise<AiMemoryStatus> {
    const { provider, providerConfig } = await this.resolveActive()
    if (!overrideConfig) {
      return provider.getStatus(providerConfig)
    }
    return provider.getStatus({
      ...providerConfig,
      serverUrl: overrideConfig.serverUrl?.trim() ?? providerConfig.serverUrl,
      dataDir: overrideConfig.dataDir?.trim() ?? providerConfig.dataDir,
      binaryPath: overrideConfig.binaryPath?.trim() ?? providerConfig.binaryPath,
      defaultWorkspace: overrideConfig.defaultWorkspace?.trim() || providerConfig.defaultWorkspace,
      authToken:
        overrideConfig.authToken !== undefined
          ? overrideConfig.authToken.trim() || undefined
          : providerConfig.authToken
    })
  }

  async listProjects(): Promise<AiMemoryRemoteProject[]> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.listProjects(providerConfig)
  }

  async createProject(
    workspace: string,
    project: string,
    repoPath?: string
  ): Promise<AiMemoryRemoteProject> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.createProject(providerConfig, workspace, project, repoPath)
  }

  async linkRepo(input: {
    repoId: string
    repoPath: string
    repoName: string
    workspace: string
    project: string
    writeMarkerFile?: boolean
  }): Promise<AiMemoryBootstrapSnapshot> {
    const { config, provider, providerConfig } = await this.resolveActive()
    let markerPath: string | undefined
    if (input.writeMarkerFile !== false) {
      markerPath = await provider.writeRepoLink(
        providerConfig,
        input.repoPath,
        input.workspace,
        input.project
      )
    }
    await this.configStore.setProjectLink({
      repoId: input.repoId,
      repoPath: input.repoPath,
      repoName: input.repoName,
      providerId: config.activeProviderId,
      workspace: input.workspace,
      project: input.project,
      markerPath,
      linkedAt: new Date().toISOString()
    })
    return this.getBootstrapSnapshot()
  }

  async unlinkRepo(input: {
    repoId: string
    repoPath: string
    removeMarkerFile?: boolean
  }): Promise<AiMemoryBootstrapSnapshot> {
    const { provider, providerConfig } = await this.resolveActive()
    if (input.removeMarkerFile) {
      await provider.removeRepoLink(providerConfig, input.repoPath)
    }
    await this.configStore.removeProjectLink(input.repoId)
    return this.getBootstrapSnapshot()
  }

  async listPages(workspace: string, project: string): Promise<AiMemoryPageSummary[]> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.listPages(providerConfig, workspace, project)
  }

  async readPage(
    workspace: string,
    project: string,
    pagePath: string
  ): Promise<AiMemoryPageDetail> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.readPage(providerConfig, workspace, project, pagePath)
  }

  async writePage(input: AiMemoryWritePageInput): Promise<AiMemoryPageDetail> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.writePage(providerConfig, input)
  }

  async deletePage(workspace: string, project: string, pagePath: string): Promise<void> {
    const { provider, providerConfig } = await this.resolveActive()
    await provider.deletePage(providerConfig, workspace, project, pagePath)
  }

  async search(
    workspace: string,
    project: string,
    query: string,
    limit?: number
  ): Promise<AiMemorySearchResult[]> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.search(providerConfig, workspace, project, query, limit)
  }

  async exportMemory(request: AiMemoryExportRequest): Promise<AiMemoryExportResult> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.exportMemory(providerConfig, request)
  }

  async importMemory(request: AiMemoryImportRequest): Promise<AiMemoryImportResult> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.importMemory(providerConfig, request)
  }

  async runMaintenance(
    workspace: string,
    project: string,
    action: AiMemoryMaintenanceAction
  ): Promise<AiMemoryMaintenanceResult> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.runMaintenance(providerConfig, workspace, project, action)
  }

  async runSetup(action: AiMemorySetupAction): Promise<AiMemorySetupResult> {
    const { config, provider, providerConfig } = await this.resolveActive()
    if (!provider.runSetup) {
      const snapshot = await this.getBootstrapSnapshot()
      return {
        ok: false,
        action,
        message: `${provider.descriptor.name} does not support automated setup from Orca.`,
        snapshot
      }
    }
    const result = await provider.runSetup(providerConfig, action)
    if (result.ok && result.detectedConfig) {
      await this.configStore.updateConfig({
        providerId: config.activeProviderId,
        providerConfig: result.detectedConfig
      })
    }
    const snapshot = await this.getBootstrapSnapshot()
    return {
      ok: result.ok,
      action: result.action,
      message: result.message,
      output: result.output,
      snapshot
    }
  }
}
