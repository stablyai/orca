// Which Orca Cloud MCP servers a Cloud bot's settings list (D7), and why a server can't be turned on.
// A bot's workers get only the team's servers its policy selects, for its own project, re-checked by the
// server at every boot and call; these reasons say ahead of time what a run would skip.
import type { CloudMcpServerView } from '../../../../shared/hosted-sandbox/cloud-mcp-server-wire'

export type CloudBotMcpBlock = 'personal' | 'other-project' | 'needs-sign-in' | 'removed'

export type CloudBotMcpRow = {
  id: string
  /** Null for a selected server this account can no longer see (deleted, or no longer the team's). */
  name: string | null
  selected: boolean
  /** Why it can't be turned on (or, when selected, why a run skips it). Null: usable. */
  blocked: CloudBotMcpBlock | null
}

function blockOf(
  server: Pick<CloudMcpServerView, 'owner' | 'projectId' | 'auth' | 'signIn'>,
  projectId: string
): CloudBotMcpBlock | null {
  if (server.owner !== 'org') {
    return 'personal'
  }
  if (server.projectId !== null && server.projectId !== projectId) {
    return 'other-project'
  }
  if (server.auth === 'oauth' && !server.signIn) {
    return 'needs-sign-in'
  }
  return null
}

/**
 * Team servers for this project first (selectable), then selected ones a run would skip, then the
 * caller's own servers (never a bot's). Team servers scoped to another project are left out unless
 * selected: they'd only be noise here.
 */
export function cloudBotMcpRows(
  servers: readonly Pick<
    CloudMcpServerView,
    'id' | 'name' | 'owner' | 'projectId' | 'auth' | 'signIn'
  >[],
  selectedIds: readonly string[],
  projectId: string
): CloudBotMcpRow[] {
  const selected = new Set(selectedIds)
  const rows: CloudBotMcpRow[] = []
  for (const server of servers) {
    const blocked = blockOf(server, projectId)
    if (blocked === 'other-project' && !selected.has(server.id)) {
      continue
    }
    rows.push({ id: server.id, name: server.name, selected: selected.has(server.id), blocked })
  }
  const seen = new Set(servers.map((server) => server.id))
  for (const id of selectedIds) {
    if (!seen.has(id)) {
      rows.push({ id, name: null, selected: true, blocked: 'removed' })
    }
  }
  const order = (row: CloudBotMcpRow) => (row.blocked === 'personal' ? 2 : row.blocked ? 1 : 0)
  return rows.sort((a, b) => order(a) - order(b))
}

/** The selection after flipping one row: a blocked row can only be turned off. */
export function toggledMcpSelection(selectedIds: readonly string[], row: CloudBotMcpRow): string[] {
  if (row.selected) {
    return selectedIds.filter((id) => id !== row.id)
  }
  return row.blocked ? [...selectedIds] : [...selectedIds, row.id]
}
