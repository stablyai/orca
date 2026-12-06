import { access, readdir } from 'node:fs/promises'
import path from 'node:path'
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
  AiMemoryStatus,
  AiMemoryWritePageInput
} from '../../shared/ai-memory/ai-memory-types'
import { AiMemoryConfigStore } from './ai-memory-config-store'
import { resolveAutoMatchedProject } from './ai-memory-auto-link'
import type { AiMemoryProvider } from './ai-memory-provider'
import { getAiMemoryProvider, listAiMemoryProviders } from './ai-memory-provider-registry'

export type OrcaKnownRepo = {
  id: string
  name: string
  path: string
  isFolderWorkspace: boolean
  projectGroupId?: string | null
  projectGroupName?: string | null
}

async function hasChildProjectMarker(dirPath: string): Promise<boolean> {
  for (const marker of ['.git', '.ai-memory.toml']) {
    try {
      await access(path.join(dirPath, marker))
      return true
    } catch {
      // Check next marker.
    }
  }
  return false
}

async function expandMultiRootFolders(repos: OrcaKnownRepo[]): Promise<OrcaKnownRepo[]> {
  const seenPaths = new Set(repos.map((repo) => path.resolve(repo.path).toLowerCase()))
  const expanded: OrcaKnownRepo[] = [...repos]

  for (const repo of repos) {
    if (!repo.isFolderWorkspace) {
      continue
    }
    try {
      const entries = await readdir(repo.path, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
          continue
        }
        const childPath = path.join(repo.path, entry.name)
        const normalized = path.resolve(childPath).toLowerCase()
        if (seenPaths.has(normalized)) {
          continue
        }
        if (await hasChildProjectMarker(childPath)) {
          seenPaths.add(normalized)
          expanded.push({
            id: `subrepo:${repo.id}:${entry.name}`,
            name: entry.name,
            path: childPath,
            isFolderWorkspace: false,
            projectGroupId: repo.id,
            projectGroupName: repo.name
          })
        }
      }
    } catch {
      // Folder may not exist on disk yet.
    }
  }

  return expanded
}

export class AiMemoryService {
  private readonly configStore: AiMemoryConfigStore
  private readonly getKnownRepos: () => OrcaKnownRepo[]

  constructor(userDataPath: string, getKnownRepos: () => OrcaKnownRepo[]) {
    this.configStore = new AiMemoryConfigStore(userDataPath)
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
        const savedLink = config.projectLinks[repo.id]
          ? { ...config.projectLinks[repo.id], source: 'manual' as const }
          : null

        let effectiveLink: AiMemoryProjectLink | null = savedLink
        if (!effectiveLink && detectedMarker) {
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
        if (!effectiveLink && projects.length > 0) {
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

  async getStatus(): Promise<AiMemoryStatus> {
    const { provider, providerConfig } = await this.resolveActive()
    return provider.getStatus(providerConfig)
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
}
