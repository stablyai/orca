import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import {
  listedServerWorkspaces,
  type ServerWorkspaces
} from '../../worktree/execution-hosts/server-workspaces'
import { sortWorktrees } from '../../worktree/workspace-list/workspace-list-ordering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

/** One computer's workspaces on Home's combined list. */
export type HomeWorkspaceSection = Readonly<{
  key: string
  /** The paired computer the rows open through. */
  pairedHostId: string
  /** Set for a server the paired computer relays; its rows open on that server. */
  server?: MobileRelayHost
  /** Null until this connection has read the computer's list. */
  rows: readonly Worktree[] | null
}>

// Archived rows are hidden and bot homes list as bots, as Home's workspace counts have it.
const listed = (rows: readonly Worktree[], now: number): Worktree[] =>
  sortWorktrees(
    rows.filter((row) => row.isArchived !== true && row.botHome !== true),
    'recent',
    now
  )

/**
 * Every shown computer's workspaces, then each server it relays. A server is listed once: under
 * its direct pairing when the phone has one (as #51647), else under the first shown computer relaying it.
 */
export function buildHomeWorkspaceSections(input: {
  /** Paired computers in Home's order. */
  hosts: readonly { id: string }[]
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo | undefined>>
  /** Each paired computer's relayed server rows, by paired host id. */
  serverWorkspaces: Readonly<Record<string, ServerWorkspaces | undefined>>
  /** One paired computer, with the servers it relays; null for every computer. */
  hostFilter: string | null
  now: number
}): HomeWorkspaceSection[] {
  const sections: HomeWorkspaceSection[] = []
  const seenServers = new Set<string>()
  for (const host of input.hosts) {
    if (input.hostFilter !== null && input.hostFilter !== host.id) {
      continue
    }
    const own = input.worktreeInfo[host.id]?.rows
    sections.push({
      key: host.id,
      pairedHostId: host.id,
      rows: own ? listed(own, input.now) : null
    })
    const relayed = input.serverWorkspaces[host.id]
    if (!relayed) {
      continue
    }
    // Null listing: the reply's own record of direct pairings decides, as on a host screen's first frame.
    const servers = listedServerWorkspaces(relayed, null)
    for (const server of servers.hosts) {
      const twin = server.installationId ?? server.hostId
      if (seenServers.has(twin)) {
        continue
      }
      seenServers.add(twin)
      sections.push({
        key: `${host.id}\n${server.hostId}`,
        pairedHostId: host.id,
        server,
        rows: listed(
          servers.worktrees.filter((row) => row.hostId === server.hostId),
          input.now
        )
      })
    }
  }
  return sections
}
