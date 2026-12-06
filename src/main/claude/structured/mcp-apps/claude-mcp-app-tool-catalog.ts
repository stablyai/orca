// Which MCP tools of a running Claude Code have a view, as its `mcp_status` reports them.

import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { readMcpAppToolUi } from '../../../../shared/mcp-apps/mcp-app-tool-ui'
import type { McpAppViewBackendTool } from '../../../native-chat/mcp-app-views/mcp-app-view-backend'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'

/** The CLI lists each tool's MCP Apps `_meta` in `mcp_status`. */
export const CLAUDE_MCP_TOOL_UI_META_CAPABILITY = 'mcp_tool_ui_meta_v1'
export const CLAUDE_MCP_READ_RESOURCE_CAPABILITY = 'mcp_read_resource_v1'
export const CLAUDE_MCP_VIEW_CALL_CAPABILITIES = [
  'mcp_call_result_not_for_model_v1',
  'mcp_call_check_permissions_v1'
] as const

export type ClaudeMcpAppTool = McpAppViewBackendTool & { server: string }

// Claude Code names an MCP tool `mcp__<server>__<tool>`, with other characters as `_`.
const normalized = (name: string): string => name.replaceAll(/[^a-zA-Z0-9_-]/g, '_')

export function claudeMcpToolName(server: string, tool: string): string {
  return `mcp__${normalized(server)}__${normalized(tool)}`
}

export function isClaudeMcpToolName(name: string): boolean {
  return name.startsWith('mcp__')
}

export class ClaudeMcpAppToolCatalog {
  private tools = new Map<string, ClaudeMcpAppTool>()
  // Every server Claude Code reported, longest name first, and whether it listed its tools yet.
  private servers: { prefix: string; listed: boolean }[] = []
  private refreshing: Promise<void> | null = null
  private refreshedAt = -Infinity

  constructor(private readonly readStatus: () => Promise<McpServerStatus[]>) {}

  /** The tool, null for a tool of a listed server that is not this one's, or undefined when the
   *  server is not listed yet and a refresh may know more. */
  find(qualifiedName: string): ClaudeMcpAppTool | null | undefined {
    const tool = this.tools.get(qualifiedName)
    if (tool) {
      return tool
    }
    // The longest matching name, so `fixture` does not claim a tool of `fixture__pending`.
    const server = this.servers.find(({ prefix }) => qualifiedName.startsWith(prefix))
    return server?.listed ? null : undefined
  }

  /** Reads the servers again unless that happened within `maxAgeMs`: a listed server may have
   *  gained a tool since, and a call of a tool it did not list is the sign of it. */
  refreshIfStale(maxAgeMs: number, now: number = Date.now()): Promise<void> {
    return now - this.refreshedAt < maxAgeMs ? Promise.resolve() : this.refresh()
  }

  toolsOf(server: string): ClaudeMcpAppTool[] {
    return [...this.tools.values()].filter((tool) => tool.server === server)
  }

  /** One read at a time: callers that arrive meanwhile wait for the same answer. */
  refresh(): Promise<void> {
    this.refreshing ??= this.readStatus()
      .then((servers) => {
        this.refreshedAt = Date.now()
        this.replace(servers)
      })
      .finally(() => {
        this.refreshing = null
      })
    return this.refreshing
  }

  private replace(servers: readonly McpServerStatus[]): void {
    const tools = new Map<string, ClaudeMcpAppTool>()
    const known: { prefix: string; listed: boolean }[] = []
    for (const server of servers) {
      // Only a connected server has listed its tools; another one may still gain them.
      const listed = server.status === 'connected' && server.tools !== undefined
      known.push({ prefix: claudeMcpToolName(server.name, ''), listed })
      if (!listed || !server.tools) {
        continue
      }
      for (const tool of server.tools) {
        tools.set(claudeMcpToolName(server.name, tool.name), {
          server: server.name,
          name: tool.name,
          ui: readMcpAppToolUi(tool._meta),
          definition: {
            name: tool.name,
            ...(tool.description ? { description: tool.description } : {})
          }
        })
      }
    }
    this.tools = tools
    this.servers = known.sort((a, b) => b.prefix.length - a.prefix.length)
  }
}

const catalogs = new WeakMap<ClaudeMcpControls, ClaudeMcpAppToolCatalog>()

/** One catalog per running CLI: its controls live as long as its connection. */
export function claudeMcpAppToolCatalog(mcp: ClaudeMcpControls): ClaudeMcpAppToolCatalog {
  let catalog = catalogs.get(mcp)
  if (!catalog) {
    catalog = new ClaudeMcpAppToolCatalog(() => mcp.status())
    catalogs.set(mcp, catalog)
  }
  return catalog
}
