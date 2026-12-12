// A Claude connection's MCP tools by the name Claude runs them under, listed once and kept small.

import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import {
  mcpAppToolCallableByApp,
  mcpAppToolResourceUri
} from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'

// A name no listing has shown is looked for again no more often than this.
const STATUS_REFRESH_MS = 5_000
// A name the last listing lacked, say while its server reconnected, is looked for again after this.
const MISSING_RETRY_MS = 30_000
const MAX_MISSING_NAMES = 256

type ClaudeMcpTool = NonNullable<McpServerStatus['tools']>[number]

export type ClaudeMcpToolEntry = {
  server: string
  tool: string
  callableByApp: boolean
  /** Set only on a tool that renders an app, with the definition the app reads. */
  app: { resourceUri: string; definition: Record<string, unknown> } | null
}

const toolNamePart = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_')

/** Claude's `mcp__<server>__` prefix; it also collapses and trims `_` in `claude.ai ` connector names. */
function claudeMcpToolPrefix(server: string): string {
  const part = toolNamePart(server)
  return `mcp__${server.startsWith('claude.ai ') ? part.replace(/_+/g, '_').replace(/^_|_$/g, '') : part}__`
}

export function claudeMcpToolName(server: string, tool: string): string {
  return `${claudeMcpToolPrefix(server)}${toolNamePart(tool)}`
}

/** The tool as MCP defines it; the CLI lists no input schema, which apps require. */
function claudeMcpToolDefinition(tool: ClaudeMcpTool): Record<string, unknown> {
  const annotations = tool.annotations ?? {}
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: { type: 'object' },
    ...(tool._meta === undefined ? {} : { _meta: tool._meta }),
    annotations: {
      ...(annotations.readOnly === undefined ? {} : { readOnlyHint: annotations.readOnly }),
      ...(annotations.destructive === undefined
        ? {}
        : { destructiveHint: annotations.destructive }),
      ...(annotations.openWorld === undefined ? {} : { openWorldHint: annotations.openWorld })
    }
  }
}

/** Null for a name two tools share, or one another listed server, in any state, could take:
 *  Claude reads the server up to the first `__`, so `mcp__a__b__t` goes to `a` even when `a__b`
 *  is connected. `a` keeps its own names, all but those under `a__b`'s prefix. */
function projectClaudeMcpTools(
  statuses: readonly McpServerStatus[]
): Map<string, ClaudeMcpToolEntry | null> {
  const prefixes = statuses.map((status) => claudeMcpToolPrefix(status.name))
  const entries = new Map<string, ClaudeMcpToolEntry | null>()
  statuses.forEach((status, index) => {
    const prefix = prefixes[index]!
    const shadowed = prefixes.some((other, at) => at !== index && prefix.startsWith(other))
    if (status.status !== 'connected' || shadowed) {
      return
    }
    for (const tool of status.tools ?? []) {
      const name = claudeMcpToolName(status.name, tool.name)
      const resourceUri = mcpAppToolResourceUri(tool._meta)
      const ambiguous = prefixes.some((other) => other !== prefix && name.startsWith(other))
      entries.set(
        name,
        entries.has(name) || ambiguous
          ? null
          : {
              server: status.name,
              tool: tool.name,
              callableByApp: mcpAppToolCallableByApp(tool._meta),
              app: resourceUri ? { resourceUri, definition: claudeMcpToolDefinition(tool) } : null
            }
      )
    }
  })
  return entries
}

class ClaudeMcpToolIndex {
  private entries = new Map<string, ClaudeMcpToolEntry | null>()
  // Names a listing lacked, and when; listing again for them at once would repeat the same answer.
  private readonly missing = new Map<string, number>()
  private listedAt = Number.NEGATIVE_INFINITY
  private listing: Promise<void> | null = null

  constructor(private readonly mcp: ClaudeMcpControls) {}

  /** `fresh` lists again unless the last listing is recent, so an app's call sees a tool's current
   *  visibility, not the one first listed for this connection. */
  async lookup(name: string, fresh = false): Promise<ClaudeMcpToolEntry | null> {
    const missedAt = this.missing.get(name)
    if (
      (fresh || !this.entries.has(name)) &&
      (fresh || missedAt === undefined || Date.now() - missedAt >= MISSING_RETRY_MS) &&
      Date.now() - this.listedAt >= STATUS_REFRESH_MS
    ) {
      await this.list()
      if (this.entries.has(name)) {
        this.missing.delete(name)
      } else {
        if (this.missing.size >= MAX_MISSING_NAMES) {
          this.missing.clear()
        }
        this.missing.set(name, Date.now())
      }
    }
    return this.entries.get(name) ?? null
  }

  private list(): Promise<void> {
    this.listing ??= this.mcp
      .status()
      .then((statuses) => {
        const entries = projectClaudeMcpTools(statuses)
        // Servers that came or went may now answer a name that was missing.
        if ([...entries.keys()].some((name) => !this.entries.has(name))) {
          this.missing.clear()
        }
        this.entries = entries
        // Only a listing that answered is fresh; a failed one rejects, so no call runs on old entries.
        this.listedAt = Date.now()
      })
      .finally(() => {
        this.listing = null
      })
    return this.listing
  }
}

// One index per connection: its journal capture and its app calls read the same listing.
const indexes = new WeakMap<ClaudeMcpControls, ClaudeMcpToolIndex>()

export function claudeMcpToolIndex(mcp: ClaudeMcpControls): ClaudeMcpToolIndex {
  let index = indexes.get(mcp)
  if (!index) {
    index = new ClaudeMcpToolIndex(mcp)
    indexes.set(mcp, index)
  }
  return index
}
