import { z } from 'zod'
import { AGENT_STATUS_STATES } from '../../shared/agent-status/contracts/agent-status-types'
import { withMirroredEvidenceReceipt } from '../../shared/agent-status/contracts/agent-status-freshness'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { makePaneKey, parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../shared/workspace-layout/terminal-surface-id'
import type {
  TrayAgentPanelAgentRow,
  TrayAgentPanelWorktreeRow
} from '../../shared/tray-agent-panel/tray-agent-panel-model'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayHostWatch
} from '../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  describeRelayHostListing,
  type DescribedRelayHost
} from '../runtime/mobile-desktop-relay/mobile-relay-host-descriptions'
import {
  SERVER_FETCH_TIMEOUT_MS,
  SERVER_WORKTREE_LIMIT,
  WorktreePsReplySchema,
  stampServerWorktreeRows
} from '../runtime/mobile-desktop-relay/server-worktree-fetch'

// Only the fields the panel reads; a row that does not parse is left out rather than guessed at.
const ServerAgentRowSchema = lazyZodSchema(() =>
  z.looseObject({
    paneKey: z.string(),
    parentPaneKey: z.string().nullable(),
    state: z.enum(AGENT_STATUS_STATES),
    updatedAt: z.number(),
    stateStartedAt: z.number(),
    toolName: z.string().nullable(),
    toolInput: z.string().nullable(),
    interrupted: z.boolean(),
    conversationName: z.string().optional(),
    displayName: z.string().nullable(),
    taskTitle: z.string().nullable(),
    prompt: z.string(),
    agentType: z.string().nullable(),
    restoredUnconfirmed: z.boolean().optional(),
    structuredHostOwned: z.literal(true).optional(),
    activity: z.looseObject({ unread: z.boolean().optional() }).optional()
  })
)

const ServerWorktreeRowSchema = lazyZodSchema(() =>
  z.looseObject({
    workspaceKind: z.enum(['git', 'folder-workspace']).optional(),
    worktreeId: z.string(),
    repoId: z.string(),
    hostId: z.string(),
    repo: z.string(),
    branch: z.string(),
    isArchived: z.boolean(),
    displayName: z.string(),
    agents: z.array(z.unknown())
  })
)

type ReceiptClocks = { updatedAt: number; mirroredEvidenceReceivedAt?: number }

/** The key this desktop mirrors a server terminal pane under, where its reads are kept. */
function localPaneKeyOf(serverPaneKey: string): string | undefined {
  const pane = parsePaneKey(serverPaneKey)
  return pane ? makePaneKey(toWebTerminalSurfaceTabId(pane.tabId), pane.leafId) : undefined
}

export function parseServerWorktreeRows(
  environmentId: string,
  rows: readonly unknown[],
  receipts: Map<string, ReceiptClocks>,
  now: number
): TrayAgentPanelWorktreeRow[] {
  const parsed: (TrayAgentPanelWorktreeRow & { hostId: string })[] = []
  for (const raw of rows) {
    const worktree = ServerWorktreeRowSchema.safeParse(raw)
    if (!worktree.success) {
      continue
    }
    const agents: TrayAgentPanelAgentRow[] = []
    for (const rawAgent of worktree.data.agents) {
      const agent = ServerAgentRowSchema.safeParse(rawAgent)
      if (!agent.success) {
        continue
      }
      const { activity, ...row } = agent.data
      const receiptKey = `${environmentId}\0${row.paneKey}`
      // The server's clock is not this one; freshness runs from when this desktop received the row.
      const received = withMirroredEvidenceReceipt(row, receipts.get(receiptKey), now)
      receipts.set(receiptKey, received)
      agents.push({
        ...received,
        localPaneKey: localPaneKeyOf(row.paneKey),
        serverUnread: activity?.unread === true
      })
    }
    parsed.push({ ...worktree.data, agents })
  }
  return stampServerWorktreeRows(environmentId, parsed)
}

/** Agents on paired Orca servers, followed only while the panel is open. */
export class TrayAgentPanelRemoteRows {
  private hosts: MobileDesktopRelayHosts | null = null
  private readonly rowsByServer = new Map<string, TrayAgentPanelWorktreeRow[]>()
  private readonly labels = new Map<string, string>()
  private readonly watches = new Map<string, MobileDesktopRelayHostWatch>()
  private readonly receipts = new Map<string, ReceiptClocks>()
  // The newest worktree.ps request per server; older or pre-removal replies are dropped.
  private readonly latestRequest = new Map<string, number>()
  private requestCount = 0
  // Servers the newest listing called available; a follow or fetch for any other server stops.
  private live = new Set<string>()
  private stopListening: (() => void) | null = null
  private onChange: (() => void) | null = null

  // The hosts object reads the user-data path when made, so it is made on first open, not at startup.
  constructor(private readonly createHosts: () => MobileDesktopRelayHosts) {}

  start(onChange: () => void): void {
    this.stop()
    this.onChange = onChange
    const hosts = (this.hosts ??= this.createHosts())
    const sync = (): void => void this.sync()
    const offStatus = hosts.onStatusChanged(sync)
    const offCatalog = hosts.onCatalogChanged?.(sync)
    this.stopListening = () => {
      offStatus()
      offCatalog?.()
    }
    sync()
  }

  stop(): void {
    this.stopListening?.()
    this.stopListening = null
    this.onChange = null
    for (const watch of this.watches.values()) {
      watch.close()
    }
    this.watches.clear()
  }

  rows(): TrayAgentPanelWorktreeRow[] {
    return [...this.rowsByServer.values()].flat()
  }

  /** The sidebar's name for a paired server, by its `runtime:` host id. */
  label(hostId: string): string | undefined {
    return this.labels.get(hostId)
  }

  private async sync(): Promise<void> {
    const hosts = this.hosts
    if (!hosts || !this.onChange) {
      return
    }
    const servers = describeRelayHostListing(await hosts.list())
    const reachable = servers.filter((server) => server.health === 'available')
    const live = new Set(reachable.map((server) => server.environmentId))
    this.live = live
    for (const server of servers) {
      this.labels.set(server.hostId, server.label)
    }
    const known = [
      ...this.rowsByServer.keys(),
      ...this.watches.keys(),
      ...this.latestRequest.keys()
    ]
    for (const environmentId of new Set(known)) {
      if (!live.has(environmentId)) {
        this.rowsByServer.delete(environmentId)
        this.latestRequest.delete(environmentId)
        this.watches.get(environmentId)?.close()
        this.watches.delete(environmentId)
      }
    }
    await Promise.all(reachable.map((server) => this.follow(hosts, server)))
    this.onChange?.()
  }

  private async follow(hosts: MobileDesktopRelayHosts, server: DescribedRelayHost): Promise<void> {
    if (!this.watches.get(server.environmentId)?.current()) {
      try {
        const watch = await hosts.watchChanges(server, server.identity, {
          onChange: () => void this.fetch(hosts, server),
          onRowsChanged: () => void this.fetch(hosts, server),
          // A concurrent follow may already hold a live watch here; drop the entry only once it ended.
          onClose: () => {
            if (!this.watches.get(server.environmentId)?.current()) {
              this.watches.delete(server.environmentId)
            }
          }
        })
        // The panel closed, or the server dropped out, while the watch was opening.
        if (!this.onChange || !this.live.has(server.environmentId)) {
          watch.close()
          return
        }
        // Another follow may have stored a live watch while this one was opening.
        if (this.watches.get(server.environmentId)?.current()) {
          watch.close()
        } else {
          this.watches.set(server.environmentId, watch)
        }
      } catch (error) {
        console.warn('[tray-agent-panel] could not follow a paired server', error)
      }
    }
    await this.fetch(hosts, server)
  }

  private async fetch(hosts: MobileDesktopRelayHosts, server: DescribedRelayHost): Promise<void> {
    if (!this.onChange || !this.live.has(server.environmentId)) {
      return
    }
    const request = ++this.requestCount
    this.latestRequest.set(server.environmentId, request)
    try {
      const response = await hosts.call(
        server,
        'worktree.ps',
        { limit: SERVER_WORKTREE_LIMIT, supportsWorktreeVisibilitySourceDefaults: true },
        { timeoutMs: SERVER_FETCH_TIMEOUT_MS, expected: server.identity }
      )
      const reply = response.ok ? WorktreePsReplySchema.safeParse(response.result) : null
      // A newer request, or the server's removal, makes this reply stale.
      if (
        !reply?.success ||
        !this.onChange ||
        this.latestRequest.get(server.environmentId) !== request
      ) {
        return
      }
      this.rowsByServer.set(
        server.environmentId,
        parseServerWorktreeRows(
          server.environmentId,
          reply.data.worktrees,
          this.receipts,
          Date.now()
        )
      )
      this.onChange()
    } catch (error) {
      console.warn('[tray-agent-panel] could not list a paired server', error)
    }
  }
}
