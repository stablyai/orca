// Reading the host's MCP server list for a launch: each server's agent and workspace switches, and
// the servers a new session gets. Read only, so a launch never writes the list.
import { createHash } from 'node:crypto'
import { lstat, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { BotToolServer } from '../../shared/bot-tools'
import {
  ALL_MCP_SERVER_WORKSPACES,
  isMcpServerOnInWorkspace,
  MCP_SERVER_AGENT_PATTERN,
  McpServerWorkspacesSchema,
  normalizeMcpAgentId,
  type McpServer,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import {
  botToolEntries,
  botToolsPath,
  readBotToolsSnapshot,
  type BotToolsSnapshot
} from '../bots/tools/bot-tools-file'
import type { BotToolEntry } from '../bots/tools/bot-tool-entry-extras'
import { mcpHostListFolder } from './mcp-host-list-folder'
import { sharedIds, type McpLaunchServers } from './mcp-shared-process-servers'
import { isFileMissing } from '../../shared/errors/errno-code'

// An entry whose workspaces Orca can't read is on nowhere, never everywhere.
const NO_WORKSPACES: McpServerWorkspaces = { later: false, on: [], off: [] }

export type McpServerSettings = Pick<
  McpServer,
  'agentsOff' | 'workspaces' | 'sharedProcess' | 'onDemand'
>

export function mcpServerSettingsOf(extras: Record<string, unknown>): McpServerSettings {
  const agentsOff = Array.isArray(extras.agentsOff)
    ? extras.agentsOff.filter(
        (agent): agent is string =>
          typeof agent === 'string' && MCP_SERVER_AGENT_PATTERN.test(agent)
      )
    : []
  const workspaces =
    extras.workspaces === undefined
      ? ALL_MCP_SERVER_WORKSPACES
      : (McpServerWorkspacesSchema.safeParse(extras.workspaces).data ?? NO_WORKSPACES)
  return {
    agentsOff: [...new Set(agentsOff)],
    workspaces,
    sharedProcess: extras.sharedProcess === true,
    ...(extras.onDemand === true ? { onDemand: true } : {})
  }
}

type LaunchWorkspace = { key: string | null } | 'any'

function isOnForLaunch(
  extras: Record<string, unknown>,
  agent: string,
  workspace: LaunchWorkspace
): boolean {
  const settings = mcpServerSettingsOf(extras)
  const normalized = normalizeMcpAgentId(agent)
  return (
    !settings.agentsOff.includes(normalized) &&
    !settings.agentsOff.includes(agent) &&
    (workspace === 'any' || isMcpServerOnInWorkspace(settings.workspaces, workspace.key))
  )
}

/** Reads the host list as it stands now (`readBotToolsSnapshot`), or as another reader just did. */
export type McpHostListRead = (folder: string) => Promise<BotToolsSnapshot>

// One write advances the epoch for every running chat; the first to compare after it reads the
// list, and the rest share that read (a later write starts a new one). A failed read isn't kept.
let epochRead: { folder: string; epoch: number; snapshot: Promise<BotToolsSnapshot> } | null = null

/** The list as read at `epoch` (`botToolsEpoch`, taken before the read): one read for every caller. */
export function mcpHostListAtEpoch(folder: string, epoch: number): Promise<BotToolsSnapshot> {
  if (epochRead?.folder === folder && epochRead.epoch === epoch) {
    return epochRead.snapshot
  }
  const read = { folder, epoch, snapshot: readBotToolsSnapshot(folder) }
  epochRead = read
  read.snapshot.catch(() => {
    if (epochRead === read) {
      epochRead = null
    }
  })
  return read.snapshot
}

/** Servers `agent` gets in `workspace` (`'any'` skips workspace scoping, e.g. health-check probes). */
export async function mcpServersForLaunch(
  agent: string,
  workspace: LaunchWorkspace,
  folder = mcpHostListFolder()
): Promise<McpLaunchServers> {
  return launchServersIn(await launchEntries(agent, workspace, folder))
}

function launchServersIn({ all, on }: LaunchEntries): McpLaunchServers {
  const names = new Set(on.map(({ server }) => server.name))
  const shared = [...sharedIds(all)].filter(([name]) => names.has(name))
  return { servers: on.map(({ server }) => server), sharedProcesses: new Map(shared) }
}

/**
 * As `mcpServersForLaunch`, with each server's digest by name: it changes only when that server or
 * its saved values or sign-in do (not when a token refreshes), so a running session can tell which
 * of its servers an edit touched.
 */
export async function mcpServersWithDigestsForLaunch(
  agent: string,
  workspace: LaunchWorkspace,
  folder = mcpHostListFolder(),
  read: McpHostListRead = readBotToolsSnapshot
): Promise<
  McpLaunchServers & {
    digests: Record<string, string>
    configFileMissing: boolean
    onDemandIds: ReadonlyMap<string, string>
  }
> {
  const { entries, sharedProcesses, digestOf, configFileMissing, onDemandIds } =
    await mcpServerEntriesForLaunch(agent, workspace, folder, read)
  return {
    servers: entries.map(({ server }) => server),
    sharedProcesses,
    digests: Object.fromEntries(entries.map(({ server }) => [server.name, digestOf(server)])),
    configFileMissing,
    onDemandIds
  }
}

// A server's digest depends on the list alone, so chats comparing against one shared read hash it once.
const digestsBySnapshot = new WeakMap<BotToolsSnapshot, Map<string, string>>()

function cachedDigestOf(
  server: BotToolServer,
  snapshot: BotToolsSnapshot,
  sharedProcesses: ReadonlyMap<string, string>,
  onDemandId?: string
): string {
  const known = digestsBySnapshot.get(snapshot) ?? new Map<string, string>()
  digestsBySnapshot.set(snapshot, known)
  const existing = known.get(server.name)
  if (existing !== undefined) {
    return existing
  }
  const digest = digestOf(server, snapshot, sharedProcesses, onDemandId)
  known.set(server.name, digest)
  return digest
}

function digestOf(
  server: BotToolServer,
  snapshot: BotToolsSnapshot,
  sharedProcesses: ReadonlyMap<string, string>,
  onDemandId?: string
): string {
  return (
    createHash('sha256')
      .update(JSON.stringify(server))
      // The snapshot's own read of the credential store, as the tools revision counts each credential.
      .update(
        'url' in server && server.credential
          ? JSON.stringify(snapshot.credentials.get(server.credential) ?? null)
          : ''
      )
      // Re-adding the same shared command changes the id in its relay URL.
      .update(sharedProcesses.get(server.name) ?? '')
      .update(onDemandId ? `on-demand:${onDemandId}` : '')
      .digest('hex')
  )
}

/** The server with `id` as a session of `agent` in `workspace` gets it; null when it's off there or gone. */
export async function mcpServerForLaunch(
  id: string,
  agent: string,
  workspace: LaunchWorkspace,
  folder = mcpHostListFolder()
) {
  const { entries, digestOf, onDemandIds } = await mcpServerEntriesForLaunch(
    agent,
    workspace,
    folder
  )
  const entry = entries.find((candidate) => candidate.id === id)
  if (!entry) {
    return null
  }
  const { server } = entry
  return {
    server,
    onDemand: onDemandIds.has(server.name)
      ? { name: server.name, revision: digestOf(server) }
      : undefined
  }
}

type LaunchEntries = { snapshot: BotToolsSnapshot; all: BotToolEntry[]; on: BotToolEntry[] }

/** The whole list, and the entries on for this launch. */
async function launchEntries(
  agent: string,
  workspace: LaunchWorkspace,
  folder: string,
  read: McpHostListRead = readBotToolsSnapshot
): Promise<LaunchEntries> {
  // Read only: a launch never writes the list, even to give an entry edited outside Orca its id.
  const snapshot = await read(folder)
  const all = botToolEntries(snapshot)
  return { snapshot, all, on: all.filter(({ extras }) => isOnForLaunch(extras, agent, workspace)) }
}

/** A server a launch gets, with its id (null for an entry edited outside Orca that has none yet). */
export type McpLaunchEntry = { id: string | null; server: BotToolServer }

/** `mcpServersForLaunch` with each server's id: a repeated id names its first entry, as
 *  `mcpServerForLaunch` finds it. */
export async function mcpServerEntriesForLaunch(
  agent: string,
  workspace: LaunchWorkspace,
  folder = mcpHostListFolder(),
  read?: McpHostListRead
): Promise<{
  entries: McpLaunchEntry[]
  configFileMissing: boolean
  onDemandIds: ReadonlyMap<string, string>
  sharedProcesses: ReadonlyMap<string, string>
  digestOf: (server: BotToolServer) => string
}> {
  const { snapshot, all, on } = await launchEntries(agent, workspace, folder, read)
  const seen = new Set<string>()
  const onDemandIds = new Map<string, string>()
  const entries = on.map(({ server, extras }) => {
    const given =
      typeof extras.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(extras.id) ? extras.id : null
    const id = given && !seen.has(given) ? given : null
    if (given) {
      seen.add(given)
    }
    if (id && extras.onDemand === true) {
      onDemandIds.set(server.name, id)
    }
    return { id, server }
  })
  const names = new Set(on.map(({ server }) => server.name))
  const sharedProcesses = new Map([...sharedIds(all)].filter(([name]) => names.has(name)))
  return {
    entries,
    configFileMissing: snapshot.text === null,
    sharedProcesses,
    onDemandIds,
    digestOf: (server) =>
      cachedDigestOf(server, snapshot, sharedProcesses, onDemandIds.get(server.name))
  }
}

/** The ids-by-name map and enabled server names for a health-check probe of `agent`. */
export async function mcpServerProblemTargets(
  agent: string,
  only: ReadonlySet<string> | null,
  folder = mcpHostListFolder()
): Promise<{ ids: Map<string, string>; names: Set<string> }> {
  const { entries } = await mcpServerEntriesForLaunch(agent, 'any', folder)
  const ids = new Map<string, string>()
  const names = new Set<string>()
  for (const { id, server } of entries) {
    if (!id) {
      continue
    }
    ids.set(server.name, id)
    if (!only || only.has(id)) {
      names.add(server.name)
    }
  }
  return { ids, names }
}

async function isLaunchBotToolsAbsent(launchDirectory: string): Promise<boolean> {
  const launchOrcaState = await lstat(dirname(botToolsPath(launchDirectory))).then(
    (entry) => (entry.isDirectory() && !entry.isSymbolicLink() ? 'dir' : 'reject'),
    (error: unknown) => (isFileMissing(error) ? 'absent' : 'reject')
  )
  if (launchOrcaState === 'absent') {
    return true
  }
  if (launchOrcaState === 'reject') {
    return false
  }
  return lstat(botToolsPath(launchDirectory)).then(
    () => false,
    (error: unknown) => isFileMissing(error)
  )
}

/** True only when `<hostFolder>`'s parent is reachable, `<hostFolder>/.orca` was never created,
 *  and `<launchDirectory>` has no `.orca/bot-tools.json`. Fails closed on any other error or symlink. */
export async function isHostMcpConfigDirAbsent(
  hostFolder: string,
  launchDirectory: string
): Promise<boolean> {
  const [parentReachable, launchReachable] = await Promise.all([
    stat(dirname(hostFolder)).then(
      (entry) => entry.isDirectory(),
      () => false
    ),
    stat(launchDirectory).then(
      (entry) => entry.isDirectory(),
      () => false
    )
  ])
  if (!parentReachable || !launchReachable) {
    return false
  }
  const hostDirAbsentOrPlainDir = await lstat(hostFolder).then(
    (entry) => entry.isDirectory() && !entry.isSymbolicLink(),
    (error: unknown) => isFileMissing(error)
  )
  if (!hostDirAbsentOrPlainDir) {
    return false
  }
  const [orcaDirAbsent, launchBotToolsAbsent] = await Promise.all([
    lstat(dirname(botToolsPath(hostFolder))).then(
      () => false,
      (error: unknown) => isFileMissing(error)
    ),
    isLaunchBotToolsAbsent(launchDirectory)
  ])
  return orcaDirAbsent && launchBotToolsAbsent
}
