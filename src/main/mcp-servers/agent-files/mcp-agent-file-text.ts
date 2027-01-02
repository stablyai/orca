// Orca's entries in an agent's own MCP file, edited as text so every other byte stays as written.
// Grok's TOML holds them in one marker block per Orca, where Grok's own saves can land too; the
// other agents' JSON can't carry a marker, so an entry there is Orca's only while it still holds
// exactly what Orca wrote (the ledger's copy).
import { isDeepStrictEqual } from 'node:util'
import type { BotToolServer } from '#shared/bot-tools'
import type { McpFileAgent } from '../../../shared/mcp-servers/mcp-servers'
import {
  agentMcpConfigEntry,
  hasOrcaBridgeCommand,
  isOrcaOwnedAgentMcpServer
} from '../../../shared/mcp/agent-mcp-config-entry'
import {
  findManagedTomlBlocks,
  type ManagedTomlMarkers
} from '../../agent-hooks/installation/configuration/managed-toml-ownership'
import { escapeTomlBasicString } from '../../codex/configuration/toml/config-toml-syntax'
import { parseAgentMcpConfigText, valueAtKeyPath } from '../agent-configs/agent-mcp-config-read'
import { removeTomlMcpServers } from '../agent-configs/toml-mcp-server-removal'
import { insertJsonProperties } from '../agent-configs/json-property-insertion'
import {
  removeEmptyJsonObjectProperty,
  removeJsonProperties
} from '../agent-configs/json-property-removal'
import {
  mcpAgentFileEntryServerId,
  mcpHostServerNameOfEntry,
  type McpAgentFileEntry
} from './mcp-agent-file-entry'

export type McpAgentFileFormat = 'toml' | 'json'

/** The servers' table in each agent's file. */
const SERVERS_KEY: Record<McpFileAgent, string> = {
  grok: 'mcp_servers',
  cursor: 'mcpServers',
  droid: 'mcpServers',
  antigravity: 'mcpServers'
}

export type McpAgentFileEdit = {
  agent: McpFileAgent
  format: McpAgentFileFormat
  markers: ManagedTomlMarkers
}

/** How the entry is spelled in the agent's file: Droid wants its transport named. */
export function mcpAgentFileValue(
  agent: McpFileAgent,
  entry: McpAgentFileEntry
): Record<string, unknown> {
  return agent === 'droid' ? { type: 'stdio', ...entry } : { ...entry }
}

/** The file's server names; null when the text doesn't parse as its format. */
export function mcpAgentFileServerNames(edit: McpAgentFileEdit, text: string): Set<string> | null {
  const parsed = parseAgentMcpConfigText(text, edit.format)
  if (!parsed) {
    return null
  }
  const servers = valueAtKeyPath(parsed, [SERVERS_KEY[edit.agent]])
  return new Set(
    typeof servers === 'object' && servers !== null && !Array.isArray(servers)
      ? Object.keys(servers)
      : []
  )
}

/** The file's names that hold another Orca's bridge entry (one pinned to another data folder). */
export function otherOrcasServerNames(
  edit: McpAgentFileEdit,
  text: string,
  userDataPath: string
): Set<string> {
  const parsed = parseAgentMcpConfigText(text, edit.format)
  const servers = valueAtKeyPath(parsed, [SERVERS_KEY[edit.agent]])
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    return new Set()
  }
  const dialect = edit.format === 'toml' ? 'grok-toml' : 'mcp-json'
  return new Set(
    Object.entries(servers).flatMap(([name, raw]) => {
      const entry = agentMcpConfigEntry(name, raw, dialect)
      const server = entry?.server
      return server &&
        isOrcaOwnedAgentMcpServer(server) &&
        !('url' in server) &&
        server.env?.ORCA_USER_DATA_PATH !== userDataPath
        ? [name]
        : []
    })
  )
}

type CommandServer = Extract<BotToolServer, { command: string }>

function ownBridge(
  edit: McpAgentFileEdit,
  name: string,
  raw: unknown,
  userDataPath: string
): CommandServer | null {
  const entry = agentMcpConfigEntry(name, raw, edit.format === 'toml' ? 'grok-toml' : 'mcp-json')
  const server = entry?.server
  return server &&
    hasOrcaBridgeCommand(server) &&
    !('url' in server) &&
    mcpHostServerNameOfEntry(name, server.env, userDataPath) !== null
    ? server
    : null
}

/** Holds only the fields Orca writes, so nothing the user added (`disabled`, a tool filter). */
function isUneditedOwnBridge(
  edit: McpAgentFileEdit,
  name: string,
  raw: unknown,
  userDataPath: string
): boolean {
  const server = ownBridge(edit, name, raw, userDataPath)
  const env = { ORCA_USER_DATA_PATH: userDataPath }
  return (
    server !== null &&
    isDeepStrictEqual(
      raw,
      mcpAgentFileValue(edit.agent, { command: server.command, args: server.args, env })
    )
  )
}

export function hasOwnAgentFileEntries(
  edit: McpAgentFileEdit,
  text: string,
  userDataPath: string
): boolean {
  const parsed = parseAgentMcpConfigText(text, edit.format)
  const servers = valueAtKeyPath(parsed, [SERVERS_KEY[edit.agent]])
  if (!parsed || typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    return false
  }
  return Object.entries(servers).some(
    ([name, value]) => ownBridge(edit, name, value, userDataPath) !== null
  )
}

/** Takes out the block's markers and this Orca's tables; anything else in the block stays in place. */
function withoutOrcaTomlTables(
  edit: McpAgentFileEdit,
  text: string,
  owned: Readonly<Record<string, unknown>>,
  userDataPath: string
): string {
  const root = SERVERS_KEY[edit.agent]
  const servers = valueAtKeyPath(parseAgentMcpConfigText(text, 'toml'), [root]) ?? {}
  // Still Orca's after a hand edit, as long as it is pinned to this data folder under Orca's name.
  const ours = Object.entries(servers)
    .filter(([name, value]) => {
      const pin = valueAtKeyPath(value, ['env', 'ORCA_USER_DATA_PATH'])
      return (
        pin === userDataPath &&
        (Object.hasOwn(owned, name) ||
          mcpHostServerNameOfEntry(name, { ORCA_USER_DATA_PATH: pin }, userDataPath) !== null)
      )
    })
    .map(([name]) => name)
  let next = ''
  let cursor = 0
  for (const block of findManagedTomlBlocks(text, edit.markers)) {
    if (!block.terminated) {
      continue
    }
    const bodyStart = text.indexOf('\n', block.markerOffset) + 1
    const bodyEnd = text.lastIndexOf('\n', block.endOffset - 2) + 1
    // One server at a time: removed together, a user's comment between two of them would go too.
    const rest = ours.reduce<string | null>(
      (body, name) => body && removeTomlMcpServers(body, root, new Set([name])),
      text.slice(bodyStart, bodyEnd)
    )
    if (rest === null) {
      continue
    }
    // An all-Orca block also takes the blank lines above it, which Orca added.
    next +=
      rest.trim() === ''
        ? text.slice(cursor, block.startOffset)
        : text.slice(cursor, block.markerOffset) + rest.replace(/^(?:[ \t]*\r?\n)+/, '')
    cursor = block.endOffset
  }
  return next + text.slice(cursor)
}

/**
 * `text` without this Orca's entries: its tables in its TOML block; in JSON each that still holds
 * what the ledger says Orca wrote (`owned`) or what it would write now (`recognized`), or when no
 * ledger exists (`unrecordedUserDataPath`) unedited entries identifiable as this Orca's, then the
 * servers' table when Orca added it (`addedTable`) and nothing else, not even a comment, is left in it.
 */
export function withoutOrcaEntries(
  edit: McpAgentFileEdit,
  text: string,
  owned: Readonly<Record<string, unknown>>,
  recognized: ReadonlyMap<string, unknown>,
  addedTable: boolean,
  userDataPath: string,
  unrecordedUserDataPath?: string
): string {
  if (edit.format === 'toml') {
    return withoutOrcaTomlTables(edit, text, owned, userDataPath)
  }
  const key = SERVERS_KEY[edit.agent]
  const parsed = parseAgentMcpConfigText(text, 'json')
  const servers = valueAtKeyPath(parsed, [key])
  if (!parsed || typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    return text
  }
  const ours = Object.entries(servers)
    .filter(
      ([name, value]) =>
        (Object.hasOwn(owned, name) && isDeepStrictEqual(value, owned[name])) ||
        (recognized.has(name) && isDeepStrictEqual(value, recognized.get(name))) ||
        (unrecordedUserDataPath !== undefined &&
          isUneditedOwnBridge(edit, name, value, unrecordedUserDataPath))
    )
    .map(([name]) => name)
  const next = removeJsonProperties(text, [key], ours)
  return addedTable ? removeEmptyJsonObjectProperty(next, [key]) : next
}

/** `text` without this Orca's JSON entries, edited or not, for servers the agent no longer gets. */
export function withoutRetiredOrcaEntries(
  edit: McpAgentFileEdit,
  text: string,
  wanted: ReadonlyMap<string, McpAgentFileEntry>,
  addedTable: boolean,
  userDataPath: string
): string {
  if (edit.format === 'toml') {
    return text
  }
  const key = SERVERS_KEY[edit.agent]
  const servers = valueAtKeyPath(parseAgentMcpConfigText(text, 'json'), [key])
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
    return text
  }
  const wantedIds = new Set([...wanted.values()].map(({ args }) => mcpAgentFileEntryServerId(args)))
  const retired = Object.entries(servers)
    .filter(([name, raw]) => {
      const server = ownBridge(edit, name, raw, userDataPath)
      return server !== null && !wantedIds.has(mcpAgentFileEntryServerId(server.args))
    })
    .map(([name]) => name)
  if (retired.length === 0) {
    return text
  }
  const next = removeJsonProperties(text, [key], retired)
  return addedTable ? removeEmptyJsonObjectProperty(next, [key]) : next
}

const tomlString = (value: string): string => `"${escapeTomlBasicString(value)}"`

function tomlTable(name: string, entry: McpAgentFileEntry, eol: string): string {
  const env = Object.entries(entry.env)
    .map(([key, value]) => `${key} = ${tomlString(value)}`)
    .join(', ')
  return [
    `[mcp_servers.${name}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(', ')}]`,
    `env = { ${env} }`
  ].join(eol)
}

/**
 * `base` (null: no file) with `entries` added, by name; entry names are TOML bare keys. Null when the
 * JSON has no object to add them to.
 */
export function withOrcaEntries(
  edit: McpAgentFileEdit,
  base: string | null,
  entries: ReadonlyMap<string, McpAgentFileEntry>
): string | null {
  if (edit.format === 'toml') {
    const text = base ?? ''
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const tables = [...entries].map(([name, entry]) => tomlTable(name, entry, eol))
    const block = [edit.markers.startMarker, tables.join(eol + eol), edit.markers.endMarker].join(
      eol
    )
    const lead = text === '' ? '' : text.endsWith('\n') ? eol : eol + eol
    return `${text}${lead}${block}${eol}`
  }
  const key = SERVERS_KEY[edit.agent]
  const values = [...entries].map(
    ([name, entry]) => [name, mcpAgentFileValue(edit.agent, entry)] as const
  )
  if (base === null) {
    return `${JSON.stringify({ [key]: Object.fromEntries(values) }, null, 2)}\n`
  }
  return hasMcpServersTable(edit, base)
    ? insertJsonProperties(base, [key], values)
    : insertJsonProperties(base, [], [[key, Object.fromEntries(values)]])
}

export function hasIncompleteMcpAgentBlock(
  edit: McpAgentFileEdit,
  text: string | null,
  userDataPath: string
): boolean {
  return (
    edit.format === 'toml' &&
    text !== null &&
    text.includes(edit.markers.startMarker) &&
    findManagedTomlBlocks(text, edit.markers).some((block) => !block.terminated) &&
    hasOwnAgentFileEntries(edit, text, userDataPath)
  )
}

/** Whether the file already has a servers' table (Orca's TOML block never adds one). */
export function hasMcpServersTable(edit: McpAgentFileEdit, text: string): boolean {
  const parsed = parseAgentMcpConfigText(text, edit.format)
  return (
    edit.format === 'toml' || (parsed !== null && Object.hasOwn(parsed, SERVERS_KEY[edit.agent]))
  )
}

/** Nothing of the user's is in it, not even a comment: the file Orca made can go. */
export function isEmptyMcpAgentFile(edit: McpAgentFileEdit, text: string): boolean {
  return edit.format === 'toml' ? text.trim() === '' : /^\s*\{\s*\}\s*$/.test(text)
}
