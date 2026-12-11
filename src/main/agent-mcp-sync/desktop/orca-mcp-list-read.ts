// Orca's own MCP server list (Settings → MCP servers), plus the workspace project's MCP overrides, for
// the Orca Cloud MCP sync. Stopgap until Orca Cloud holds MCP servers itself: config only, never a
// secret header, secret env value or sign-in token (see orca-mcp-sync-servers.ts).
import type { Project } from '../../../shared/project/project-types'
import type { LocalMcpServer } from '../../../shared/agent-mcp-sync/mcp-sync-plan'
import { orcaMcpServersForSync } from '../../../shared/agent-mcp-sync/orca-mcp-sync-servers'
import { readHostEntries, readMcpHostList } from '../../mcp-servers/mcp-host-list'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'

export type OrcaMcpWorkspace = { repoId?: string | undefined; projectId?: string | undefined }

export async function readOrcaMcpServers(
  workspace: OrcaMcpWorkspace,
  getProjects: (() => readonly Project[]) | undefined,
  folder = mcpHostListFolder()
): Promise<LocalMcpServer[]> {
  try {
    const [{ servers: views }, { entries }] = await Promise.all([
      readMcpHostList(folder),
      readHostEntries(folder)
    ])
    const project = workspace.projectId
      ? getProjects?.().find((entry) => entry.id === workspace.projectId)
      : undefined
    return orcaMcpServersForSync({
      views,
      storedById: new Map(entries.map((entry) => [entry.id, entry.server])),
      workspaceKey: workspace.repoId ?? null,
      ...(project?.config?.mcpServers ? { projectMcp: project.config.mcpServers } : {})
    })
  } catch (error) {
    // An unreadable list syncs the agent configs as before.
    console.warn(
      `[cloud-mcp-sync] Orca's MCP list unreadable (${error instanceof Error ? error.message : String(error)})`
    )
    return []
  }
}
