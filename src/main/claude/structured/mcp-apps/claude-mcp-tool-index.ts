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

function hasMatchingPrefix(prefixes: readonly string[], value: string): boolean {
  let lo = 0
  let hi = prefixes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (prefixes[mid]! <= value) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo > 0 && value.startsWith(prefixes[lo - 1]!)
}

/** Null for a name two tools share, or one another listed server, in any state, could take:
 *  Claude reads the server up to the first `__`, so `mcp__a__b__t` goes to `a` even when `a__b`
 *  is connected. `a` keeps its own names, all but those under `a__b`'s prefix. */
function projectClaudeMcpTools(
  statuses: readonly McpServerStatus[]
): Map<string, ClaudeMcpToolEntry | null> {
  const prefixes = statuses.map((status) => claudeMcpToolPrefix(status.name))
  const prefixCounts = new Map<string, number>()
  for (const prefix of prefixes) {
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1)
  }
  const sortedUnique = [...prefixCounts.keys()].sort()
  const shadowedPrefixes = new Set<string>()
  const childPrefixes = new Map<string, string[]>()
  const ancestors: string[] = []
  for (const prefix of sortedUnique) {
    while (ancestors.length > 0 && !prefix.startsWith(ancestors.at(-1)!)) {
      ancestors.pop()
    }
    if (ancestors.length > 0) {
      shadowedPrefixes.add(prefix)
      // Direct children cover all deeper descendants, keeping each list prefix-free for binary search.
      if (ancestors.length === 1) {
        const root = ancestors[0]!
        let children = childPrefixes.get(root)
        if (!children) {
          children = []
          childPrefixes.set(root, children)
        }
        children.push(prefix)
      }
    }
    if ((prefixCounts.get(prefix) ?? 0) > 1) {
      shadowedPrefixes.add(prefix)
    }
    ancestors.push(prefix)
  }

  const entries = new Map<string, ClaudeMcpToolEntry | null>()
  statuses.forEach((status, index) => {
    const prefix = prefixes[index]!
    if (status.status !== 'connected' || shadowedPrefixes.has(prefix)) {
      return
    }
    const children = childPrefixes.get(prefix)
    for (const tool of status.tools ?? []) {
      const name = `${prefix}${toolNamePart(tool.name)}`
      const ambiguous = children !== undefined && hasMatchingPrefix(children, name)
      if (ambiguous || entries.has(name)) {
        entries.set(name, null)
        continue
      }
      const resourceUri = mcpAppToolResourceUri(tool._meta)
      entries.set(name, {
        server: status.name,
        tool: tool.name,
        callableByApp: mcpAppToolCallableByApp(tool._meta),
        app: resourceUri ? { resourceUri, definition: claudeMcpToolDefinition(tool) } : null
      })
    }
  })
  return entries
}

class ClaudeMcpToolIndex {
  private entries = new Map<string, ClaudeMcpToolEntry | null>()
  // Deferred until a lookup runs so command-menu refreshes pay zero projection cost.
  private pendingStatuses: readonly McpServerStatus[] | null = null
  // Names a listing lacked, and when; listing again for them at once would repeat the same answer.
  private readonly missing = new Map<string, number>()
  private listedAt = Number.NEGATIVE_INFINITY
  private listing: Promise<McpServerStatus[]> | null = null
  private generation = 0
  private listSeq = 0
  private appliedSeq = 0

  constructor(private readonly mcp: ClaudeMcpControls) {}

  /** Clears cached entries when a server reconnects or toggles so stale visibility cannot linger. */
  invalidate(): void {
    this.generation += 1
    this.entries = new Map()
    this.pendingStatuses = null
    this.missing.clear()
    this.listedAt = Number.NEGATIVE_INFINITY
    this.listing = null
  }

  /** Fetches a fresh MCP server status listing and updates the index unless invalidated in flight. */
  refresh(): Promise<McpServerStatus[]> {
    return this.list(true)
  }

  /** `fresh` revalidates a cached entry in the background after `STATUS_REFRESH_MS` without
   *  blocking the caller's tool call, and bypasses the missing-name backoff on a cache miss. */
  async lookup(name: string, fresh = false): Promise<ClaudeMcpToolEntry | null> {
    this.ensureProjected()
    if (this.entries.has(name)) {
      if (fresh && Date.now() - this.listedAt >= STATUS_REFRESH_MS) {
        // Revalidate on the next turn so the caller's mcp_call reaches stdin before mcp_status.
        const generation = this.generation
        const scheduled = setImmediate(() => {
          if (
            this.generation === generation &&
            !this.listing &&
            Date.now() - this.listedAt >= STATUS_REFRESH_MS
          ) {
            void this.list().catch(() => {})
          }
        })
        scheduled.unref?.()
      }
      return this.entries.get(name) ?? null
    }
    const missedAt = this.missing.get(name)
    if (
      (fresh || missedAt === undefined || Date.now() - missedAt >= MISSING_RETRY_MS) &&
      Date.now() - this.listedAt >= STATUS_REFRESH_MS
    ) {
      let generation = this.generation
      await this.list()
      this.ensureProjected()
      // If a reconnect or toggle invalidated the index while waiting, await the replacement listing.
      while (this.generation !== generation) {
        generation = this.generation
        if (this.entries.has(name) || Date.now() - this.listedAt < STATUS_REFRESH_MS) {
          break
        }
        await this.list()
        this.ensureProjected()
      }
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

  private ensureProjected(): void {
    const statuses = this.pendingStatuses
    if (!statuses) {
      return
    }
    const entries = projectClaudeMcpTools(statuses)
    this.pendingStatuses = null
    // Servers that came or went may now answer a name that was missing.
    if (this.missing.size > 0) {
      for (const name of entries.keys()) {
        if (!this.entries.has(name)) {
          this.missing.clear()
          break
        }
      }
    }
    this.entries = entries
  }

  private list(forceNew = false): Promise<McpServerStatus[]> {
    if (!forceNew && this.listing) {
      return this.listing
    }
    const generation = this.generation
    const seq = ++this.listSeq
    const run = this.mcp
      .status()
      .then((statuses) => {
        if (this.generation === generation && seq > this.appliedSeq) {
          this.appliedSeq = seq
          this.pendingStatuses = statuses
          this.listedAt = Date.now()
        }
        return statuses
      })
      .finally(() => {
        if (this.listing === run) {
          this.listing = null
        }
      })
    this.listing = run
    return run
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
