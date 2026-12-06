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
} from '../../../shared/ai-memory/ai-memory-types'
import type {
  AiMemoryProvider,
  AiMemoryProviderSetupResult,
  DetectedRepoMarker
} from '../ai-memory-provider'
import {
  detectAkitaBinaryPath,
  detectAkitaServerUrl,
  getDefaultAkitaDataDir,
  readAkitaRepoMarker,
  removeAkitaRepoMarker,
  runAkitaCli,
  writeAkitaRepoMarker
} from './akita-ai-memory-cli'
import {
  akitaHttpRequest,
  isRecord,
  normalizeServerUrl,
  readNumber,
  readString
} from './akita-ai-memory-http'
import {
  deleteAkitaPage,
  extractArray,
  listAkitaPages,
  readAkitaPage,
  searchAkitaPages,
  writeAkitaPage
} from './akita-ai-memory-pages'
import {
  exportAkitaMemory,
  importAkitaMemory,
  runAkitaMaintenance
} from './akita-ai-memory-transfer'
import { runAkitaSetup } from './akita-ai-memory-setup'

export class AkitaAiMemoryProvider implements AiMemoryProvider {
  readonly descriptor: AiMemoryProviderDescriptor = {
    id: 'akita-ai-memory',
    name: 'AI Memory (Akita)',
    description:
      'Git-versioned Markdown wiki + SQLite FTS5 & local vector index with MCP, hooks, and project scoping.',
    homepageUrl: 'https://github.com/akitaonrails/ai-memory',
    capabilities: {
      supportsProjects: true,
      supportsPages: true,
      supportsSearch: true,
      supportsCreateEdit: true,
      supportsDeleteRestore: true,
      supportsImport: true,
      supportsExport: true,
      supportsProjectLink: true,
      supportsWebUi: true,
      supportsMaintenance: true
    }
  }

  async getDefaultConfig(): Promise<AiMemoryProviderConfig> {
    const dataDir = getDefaultAkitaDataDir()
    const [binaryPath, serverUrl] = await Promise.all([
      detectAkitaBinaryPath(dataDir),
      detectAkitaServerUrl(dataDir)
    ])
    return {
      serverUrl,
      dataDir,
      binaryPath,
      defaultWorkspace: 'default'
    }
  }

  async getStatus(config: AiMemoryProviderConfig): Promise<AiMemoryStatus> {
    const serverUrl = normalizeServerUrl(config.serverUrl)
    const [versionRes, adminRes, projectsRes] = await Promise.all([
      runAkitaCli(config, ['--version'], { timeoutMs: 8_000 }),
      akitaHttpRequest(config, '/admin/status', { timeoutMs: 5_000 }),
      akitaHttpRequest(config, '/api/v1/projects', { timeoutMs: 5_000 })
    ])

    const installed = versionRes.ok
    const running = adminRes.ok || projectsRes.ok
    const projects = projectsRes.ok ? extractArray(projectsRes.data, 'projects', 'items') : []
    const adminData = adminRes.ok && isRecord(adminRes.data) ? adminRes.data : null
    const adminCounts = adminData && isRecord(adminData.counts) ? adminData.counts : null
    const version =
      (versionRes.ok ? versionRes.stdout.split(/\r?\n/)[0]?.trim() : undefined) ??
      (adminData ? readString(adminData, 'version') : undefined)
    const pageCount =
      (adminCounts ? readNumber(adminCounts, 'pages_latest', 'pages_all') : undefined) ??
      (adminData ? readNumber(adminData, 'page_count', 'pages', 'total_pages') : undefined)

    return {
      providerId: this.descriptor.id,
      providerName: this.descriptor.name,
      installed,
      running,
      version,
      serverUrl,
      webUiUrl: running ? `${serverUrl}/web/` : undefined,
      dataDir: config.dataDir,
      binaryPath: config.binaryPath,
      projectCount: projects.length,
      pageCount,
      error: running
        ? undefined
        : `Server unreachable at ${serverUrl} (${adminRes.ok ? 'unknown' : adminRes.error})`
    }
  }

  async listProjects(config: AiMemoryProviderConfig): Promise<AiMemoryRemoteProject[]> {
    const res = await akitaHttpRequest(config, '/api/v1/projects')
    if (!res.ok) {
      throw new Error(`Failed to list projects: ${res.error}`)
    }
    const items = extractArray(res.data, 'projects', 'items')
    const result: AiMemoryRemoteProject[] = []
    for (const item of items) {
      if (!isRecord(item)) {
        continue
      }
      const project = readString(item, 'project_name', 'project', 'name', 'slug')
      if (!project) {
        continue
      }
      const workspace = readString(item, 'workspace_name', 'workspace') ?? config.defaultWorkspace
      result.push({
        workspace,
        project,
        identity: readString(item, 'identity'),
        repoPath: readString(item, 'repo_path', 'repoPath'),
        pageCount: readNumber(item, 'page_count', 'pageCount', 'pages'),
        updatedAt: readString(
          item,
          'last_updated',
          'last_activity',
          'updated_at',
          'updatedAt',
          'last_activity_at'
        ),
        accessMode: readString(item, 'access_mode', 'accessMode')
      })
    }
    return result.sort((a, b) => a.project.localeCompare(b.project))
  }

  async createProject(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    repoPath?: string
  ): Promise<AiMemoryRemoteProject> {
    const args = ['project', 'init', '--workspace', workspace, '--project', project]
    if (repoPath) {
      args.push('--repo-path', repoPath)
    }
    const cli = await runAkitaCli(config, args, { cwd: repoPath })
    if (!cli.ok) {
      await writeAkitaPage(config, {
        workspace,
        project,
        path: 'notes/project-overview.md',
        title: `${project} Overview`,
        content: `# ${project}\n\nProject memory initialized from Orca.\n`
      })
    }
    return { workspace, project, repoPath, pageCount: 1 }
  }

  async detectRepoLink(
    _config: AiMemoryProviderConfig,
    repoPath: string
  ): Promise<DetectedRepoMarker | null> {
    return readAkitaRepoMarker(repoPath)
  }

  async writeRepoLink(
    _config: AiMemoryProviderConfig,
    repoPath: string,
    workspace: string,
    project: string
  ): Promise<string> {
    return writeAkitaRepoMarker(repoPath, workspace, project)
  }

  async removeRepoLink(_config: AiMemoryProviderConfig, repoPath: string): Promise<void> {
    await removeAkitaRepoMarker(repoPath)
  }

  listPages(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string
  ): Promise<AiMemoryPageSummary[]> {
    return listAkitaPages(config, workspace, project)
  }

  readPage(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    pagePath: string
  ): Promise<AiMemoryPageDetail> {
    return readAkitaPage(config, workspace, project, pagePath)
  }

  writePage(
    config: AiMemoryProviderConfig,
    input: AiMemoryWritePageInput
  ): Promise<AiMemoryPageDetail> {
    return writeAkitaPage(config, input)
  }

  deletePage(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    pagePath: string
  ): Promise<void> {
    return deleteAkitaPage(config, workspace, project, pagePath)
  }

  search(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    query: string,
    limit?: number
  ): Promise<AiMemorySearchResult[]> {
    return searchAkitaPages(config, workspace, project, query, limit)
  }

  exportMemory(
    config: AiMemoryProviderConfig,
    request: AiMemoryExportRequest
  ): Promise<AiMemoryExportResult> {
    return exportAkitaMemory(config, request)
  }

  importMemory(
    config: AiMemoryProviderConfig,
    request: AiMemoryImportRequest
  ): Promise<AiMemoryImportResult> {
    return importAkitaMemory(config, request)
  }

  runMaintenance(
    config: AiMemoryProviderConfig,
    workspace: string,
    project: string,
    action: AiMemoryMaintenanceAction
  ): Promise<AiMemoryMaintenanceResult> {
    return runAkitaMaintenance(config, workspace, project, action)
  }

  runSetup(
    config: AiMemoryProviderConfig,
    action: AiMemorySetupAction
  ): Promise<AiMemoryProviderSetupResult> {
    return runAkitaSetup(config, action)
  }
}
