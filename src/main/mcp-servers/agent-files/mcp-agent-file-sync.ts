// Grok's, Cursor's and Droid's terminal CLIs read MCP servers only from their own file, so once the
// user allows it per agent, Orca keeps one `orca mcp connect` entry per server there (on for that
// agent), and takes them back out when the server goes, is turned off for the agent, or the consent
// is withdrawn. Entries another Orca or the user owns are never touched.
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  isBlankFileContent,
  isCrashBlankedFileContent
} from '#shared/file-content/blank-file-content'
import { MCP_FILE_AGENTS, type McpFileAgent } from '#shared/mcp-servers/mcp-servers'
import { thisAppOrcaCliLauncher } from '../../cli/launchers/this-app-orca-cli-launcher'
import {
  createAgentConfig,
  readAgentConfigBackupText,
  readAgentConfigText,
  removeAgentConfigIfUnchanged,
  restoreHeldAgentConfig,
  writeAgentConfigIfUnchanged,
  type AgentConfigRemoval
} from '../agent-configs/agent-config-file-write'
import {
  agentMcpConfigLocations,
  type AgentMcpConfigContext
} from '../agent-configs/agent-mcp-config-locations'
import { agentFilesOf, readHostEntries } from '../mcp-host-list'
import { mcpServerSettingsOf } from '../mcp-host-list-launch'
import { mcpHostListFolder } from '../mcp-host-list-folder'
import { onMcpHostListChanged } from '../mcp-host-list-changes'
import {
  longMcpAgentFileEntryName,
  mcpAgentFileEntry,
  mcpAgentFileEntryName,
  mcpAgentFileHeldPath,
  mcpAgentFileMarkers,
  mcpHostServerNameOfEntry,
  type McpAgentFileEntry
} from './mcp-agent-file-entry'
import { McpAgentFileLedger, type McpAgentFileRecord } from './mcp-agent-file-ledger'
import {
  hasIncompleteMcpAgentBlock,
  hasMcpServersTable,
  hasOwnAgentFileEntries,
  isEmptyMcpAgentFile,
  mcpAgentFileServerNames,
  mcpAgentFileValue,
  otherOrcasServerNames,
  withOrcaEntries,
  withoutOrcaEntries,
  withoutRetiredOrcaEntries,
  type McpAgentFileEdit
} from './mcp-agent-file-text'

/** A file that changes under every attempt is left for the next change to sync. */
const ATTEMPTS = 3

export type McpAgentFileSyncDeps = {
  /** The host list's folder. */
  folder: string
  userDataPath: string
  /** This app's CLI; null when it can't be found, so no entry can be written. */
  launcher: string | null
  context: AgentMcpConfigContext
  ledger: McpAgentFileLedger
  log: (message: string) => void
}

export async function syncMcpAgentFiles(deps: McpAgentFileSyncDeps): Promise<void> {
  const { entries, file } = await readHostEntries(deps.folder)
  const agentFiles = agentFilesOf(file)
  for (const agent of MCP_FILE_AGENTS) {
    if (agentFiles[agent] && deps.launcher === null) {
      deps.log(`[mcp-servers] Orca's CLI wasn't found, so ${agent}'s MCP file is left as it is`)
      continue
    }
    const { launcher, userDataPath, context } = deps
    const wanted = new Map<string, McpAgentFileEntry>(
      agentFiles[agent] && launcher !== null
        ? entries
            .filter((entry) => !mcpServerSettingsOf(entry.extras).agentsOff.includes(agent))
            .map((entry) => [
              mcpAgentFileEntryName(entry.server.name, userDataPath, agent),
              mcpAgentFileEntry({ userDataPath, launcher }, entry.id, agent, context.platform)
            ])
        : []
    )
    try {
      await syncAgentFile(agent, wanted, deps)
    } catch (error) {
      deps.log(`[mcp-servers] couldn't update ${agent}'s MCP file: ${String(error)}`)
    }
  }
}

async function syncAgentFile(
  agent: McpFileAgent,
  wanted: ReadonlyMap<string, McpAgentFileEntry>,
  deps: McpAgentFileSyncDeps
): Promise<void> {
  const [location] = await agentMcpConfigLocations(agent, deps.context)
  if (!location) {
    return
  }
  const edit: McpAgentFileEdit = {
    agent,
    format: location.format,
    markers: mcpAgentFileMarkers(deps.userDataPath)
  }
  // A file Orca wrote where GROK_HOME (or the others) used to point loses its entries too.
  const { files } = await deps.ledger.read()
  const retired = Object.entries(files)
    .filter(([path, record]) => record.agent === agent && path !== location.path)
    .map(([path]) => path)
  for (const path of retired) {
    try {
      await syncFile(path, edit, new Map(), deps)
    } catch (error) {
      // Its record stays, so the next sync tries again; the file the agent reads now can't wait on it.
      deps.log(`[mcp-servers] couldn't take Orca's entries out of ${path}: ${String(error)}`)
    }
  }
  // Reuse a known record only if no other file operation has intervened.
  const current = retired.length === 0 ? files[location.path] : undefined
  await syncFile(location.path, edit, wanted, deps, current)
}

async function syncFile(
  path: string,
  edit: McpAgentFileEdit,
  wanted: ReadonlyMap<string, McpAgentFileEntry>,
  deps: McpAgentFileSyncDeps,
  current?: McpAgentFileRecord
): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (await syncFileOnce(path, edit, wanted, deps, attempt === 0 ? current : undefined)) {
      return
    }
  }
  deps.log(`[mcp-servers] ${path} kept changing; it syncs again on the next change`)
}

/** Unrecorded files already proven to have no orphaned entries for this Orca this run. */
const checkedUnrecordedClean = new Set<string>()
const MAX_CHECKED_CLEAN = 64

function markUnrecordedClean(key: string): void {
  if (checkedUnrecordedClean.size >= MAX_CHECKED_CLEAN) {
    checkedUnrecordedClean.clear()
  }
  checkedUnrecordedClean.add(key)
}

/** The text the edit starts from; only the real bytes are compared when publishing. */
function editBase(
  edit: McpAgentFileEdit,
  current: string | null,
  lastWritten: string | null
): string | null {
  if (current === null || !isBlankFileContent(current)) {
    return current
  }
  // A crash can leave a file holding only NULs (#18766): Orca's last write keeps the user's text
  // in its `before`; without one it is as if there were no file (empty text for TOML).
  if (current.includes('\0')) {
    return lastWritten ?? (edit.format === 'toml' ? '' : null)
  }
  // Whitespace still parses as TOML. An empty JSON file counts as none, so servers the user
  // removed by emptying it are never written back.
  return edit.format === 'toml' ? current : null
}

/** False when the file changed while it was being written, so the caller reads it again. */
async function syncFileOnce(
  path: string,
  edit: McpAgentFileEdit,
  wanted: ReadonlyMap<string, McpAgentFileEntry>,
  deps: McpAgentFileSyncDeps,
  currentRecord?: McpAgentFileRecord
): Promise<boolean> {
  const record = currentRecord ?? (await deps.ledger.read()).files[path] ?? null
  const cleanKey = `${deps.userDataPath}\0${path}`
  if (record || wanted.size > 0) {
    checkedUnrecordedClean.delete(cleanKey)
  }
  const held = mcpAgentFileHeldPath(path, deps.userDataPath)
  if (record) {
    // A removal that stopped mid-way (a quit or crash) left the file held: it goes back first.
    await restoreHeldAgentConfig(held, path)
  }
  const nothingToDo = !record && wanted.size === 0
  if (nothingToDo && checkedUnrecordedClean.has(cleanKey)) {
    return true
  }
  const current = await readAgentConfigText(path)
  // Without a record, the rolling `.bak` holds the only surviving copy of a NUL-filled file's text;
  // rebuilding from it also keeps the next material write from replacing it with a bridge-only file.
  const lastWritten =
    record?.written ??
    (isCrashBlankedFileContent(current) ? await readAgentConfigBackupText(path) : null)
  const base = editBase(edit, current, lastWritten)
  if (
    nothingToDo &&
    (base === null ||
      (edit.format === 'toml'
        ? !base.includes(edit.markers.startMarker)
        : !base.includes('ORCA_USER_DATA_PATH') ||
          !hasOwnAgentFileEntries(edit, base, deps.userDataPath)))
  ) {
    markUnrecordedClean(cleanKey)
    return true
  }
  if (base !== null && mcpAgentFileServerNames(edit, base) === null) {
    deps.log(`[mcp-servers] ${path} doesn't parse, so Orca leaves it as it is`)
    return true
  }
  const entryValues = (entries: ReadonlyMap<string, McpAgentFileEntry>) =>
    [...entries].map(([name, entry]) => [name, mcpAgentFileValue(edit.agent, entry)] as const)
  // Untouched since Orca's last write, the file goes back to exactly what it was; edited since,
  // only Orca's own entries come out and the user's edits stay.
  const unowned =
    record && base === record.written
      ? record.before
      : base === null
        ? null
        : withoutOrcaEntries(
            edit,
            base,
            record?.entries ?? {},
            new Map(entryValues(wanted)),
            record?.addedTable ?? false,
            deps.userDataPath,
            record ? undefined : deps.userDataPath
          )
  // An edited entry stays only while the agent still gets its server.
  const before =
    unowned === null
      ? null
      : withoutRetiredOrcaEntries(
          edit,
          unowned,
          wanted,
          record?.addedTable ?? false,
          deps.userDataPath
        )
  const created = base === null || (record?.created ?? false)
  const taken = before === null ? new Set<string>() : mcpAgentFileServerNames(edit, before)
  // A name the user (or another Orca) already uses stays theirs, and so does a server name the user
  // keeps in the agent itself: that server runs from there, not twice. Another Orca's bridge entry
  // under the bare name (an older build) doesn't count as the user's; a copy of this Orca's own entry
  // the user renamed does, and so does an own entry they edited, under its long name too.
  const orcaNames =
    before === null ? new Set<string>() : otherOrcasServerNames(edit, before, deps.userDataPath)
  const adding = new Map(
    [...wanted].filter(([name, entry]) => {
      const serverName = mcpHostServerNameOfEntry(name, entry.env, deps.userDataPath) ?? name
      return (
        !taken?.has(name) &&
        !taken?.has(longMcpAgentFileEntryName(serverName, deps.userDataPath)) &&
        !(taken?.has(serverName) && !orcaNames.has(serverName))
      )
    })
  )
  const added = adding.size > 0 ? withOrcaEntries(edit, before, adding) : before
  if (taken === null || (added !== null && mcpAgentFileServerNames(edit, added) === null)) {
    deps.log(`[mcp-servers] Orca's entries wouldn't fit ${path}, so it's left as it is`)
    return true
  }
  if (adding.size > 0 && added === null) {
    deps.log(`[mcp-servers] ${path} has no object to hold Orca's entries, so it's left as it is`)
    return true
  }
  // A file Orca made goes once nothing of the user's is in it.
  const next =
    added !== null && adding.size === 0 && created && isEmptyMcpAgentFile(edit, added)
      ? null
      : added
  if (
    next !== current &&
    !(await publish(path, next, current, { held, emptyText: edit.format === 'toml' ? '' : '{}\n' }))
  ) {
    return false
  }
  // Keep retired paths discoverable until a damaged block around our bridge is repaired.
  const pendingCleanup =
    record && adding.size === 0 && hasIncompleteMcpAgentBlock(edit, next, deps.userDataPath)
  if (pendingCleanup) {
    deps.log(`[mcp-servers] An incomplete Orca block remains in ${path}, so cleanup will retry`)
  }
  // An entry the user edited stays recorded, so a later sync doesn't take it for an unrecorded one.
  const recorded = [
    ...Object.entries(record?.entries ?? {}).filter(([name]) => taken.has(name)),
    ...entryValues(adding)
  ]
  await deps.ledger.set(
    path,
    next !== null && (recorded.length > 0 || pendingCleanup)
      ? {
          agent: edit.agent,
          created,
          addedTable: record?.addedTable ?? (before === null || !hasMcpServersTable(edit, before)),
          before,
          written: next,
          entries: Object.fromEntries(recorded)
        }
      : null
  )
  return true
}

/** Writes `next` (null deletes the file) only while the file still holds `current`. */
async function publish(
  path: string,
  next: string | null,
  current: string | null,
  removal: AgentConfigRemoval
): Promise<boolean> {
  if (current === null) {
    await mkdir(dirname(path), { recursive: true })
    return await createAgentConfig(path, next ?? '')
  }
  return next === null
    ? await removeAgentConfigIfUnchanged(path, current, removal)
    : await writeAgentConfigIfUnchanged(path, next, current)
}

/**
 * Syncs now and after every change to this host's list, one run at a time; a change during a run
 * runs it once more. Returns the stop.
 */
export function startMcpAgentFileSync(): () => void {
  const folder = mcpHostListFolder()
  const userDataPath = getAppEnvironment().getPath('userData')
  // Once: this run of Orca's launcher doesn't move.
  const launcher = thisAppOrcaCliLauncher(userDataPath)
  const deps = (): McpAgentFileSyncDeps => ({
    folder,
    userDataPath,
    launcher,
    context: { homeDir: homedir(), env: process.env, platform: process.platform },
    ledger: new McpAgentFileLedger(join(folder, '.orca', 'agent-files-ledger.json')),
    log: (message) => console.warn(message)
  })
  let running = false
  let again = false
  const run = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        await syncMcpAgentFiles(deps()).catch((error: unknown) =>
          console.warn('[mcp-servers] couldn’t sync agents’ MCP files:', error)
        )
      } while (again)
    } finally {
      running = false
    }
  }
  const stop = onMcpHostListChanged(() => void run())
  void run()
  return stop
}
