import {
  McpServerWorkspacesSchema,
  mergeMcpServerWorkspaces,
  isMcpServerOnInWorkspace,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import type { HostEntry } from './mcp-host-list'
import { mcpServerSettingsOf as settingsOf } from './mcp-host-list-launch'

export function withoutAccount(entries: HostEntry[], entry: HostEntry): HostEntry[] {
  const remaining = entries.filter((candidate) => candidate !== entry)
  const group = entry.extras.accountGroup
  if (group) {
    const siblings = remaining.filter((candidate) => candidate.extras.accountGroup === group)
    if (siblings.length === 1) {
      const { accountGroup: _group, ...extras } = siblings[0]!.extras
      return remaining.map((candidate) =>
        candidate === siblings[0] ? { ...candidate, extras } : candidate
      )
    }
  }
  return remaining
}

export function assignAccountWorkspaces(
  entries: HostEntry[],
  entry: HostEntry,
  workspaces: McpServerWorkspaces,
  base?: McpServerWorkspaces
): HostEntry[] {
  const stored = settingsOf(entry.extras).workspaces
  const next = base
    ? McpServerWorkspacesSchema.parse(mergeMcpServerWorkspaces(stored, base, workspaces))
    : workspaces
  if (JSON.stringify(next) === JSON.stringify(stored)) {
    return entries
  }
  const group = entry.extras.accountGroup
  // Claim workspaces and release them from sibling accounts in the same transaction.
  return entries.map((candidate) => {
    if (candidate === entry) {
      return { ...entry, extras: { ...entry.extras, workspaces: next } }
    }
    if (!group || candidate.extras.accountGroup !== group) {
      return candidate
    }
    const other = settingsOf(candidate.extras).workspaces
    return {
      ...candidate,
      extras: { ...candidate.extras, workspaces: withoutAssigned(other, next) }
    }
  })
}

function withoutAssigned(
  other: McpServerWorkspaces,
  assigned: McpServerWorkspaces
): McpServerWorkspaces {
  if (assigned.later) {
    return {
      later: false,
      on: assigned.off.filter((key) => isMcpServerOnInWorkspace(other, key)),
      off: []
    }
  }
  const claimed = new Set(assigned.on)
  return McpServerWorkspacesSchema.parse(
    other.later
      ? { later: true, on: [], off: [...new Set([...other.off, ...claimed])] }
      : { later: false, on: other.on.filter((key) => !claimed.has(key)), off: [] }
  )
}
