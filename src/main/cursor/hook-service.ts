import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  buildManagedCommandDefinition,
  type HookDefinition
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  parseHooksJsonText,
  readHooksJson
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  readHooksJsonRemote,
  writeHooksJsonRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { CURSOR_EVENTS, type CursorEvent } from './hook-events'
import { getManagedCommand, getManagedScript, getPosixManagedCommand } from './hook-script'
import {
  refreshWindowsCursorWrapperScripts,
  writeWindowsCursorWrapperScripts
} from './windows-hook-files'

function getConfigPath(): string {
  return join(homedir(), '.cursor', 'hooks.json')
}

function getManagedScriptFileName(): string {
  return process.platform === 'win32' ? 'cursor-hook.cmd' : 'cursor-hook.sh'
}

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(getManagedScriptFileName())
}

type ManagedEntryScan = { events: CursorEvent[]; outdated: boolean }

// Include the old core registration so upgrades can replace it with the per-event wrapper.
function createCursorManagedCommandMatcher(): (command: string | undefined) => boolean {
  const scriptFileName = getManagedScriptFileName()
  const fileNames =
    process.platform === 'win32'
      ? [scriptFileName, ...CURSOR_EVENTS.map((event) => `cursor-${event}.cmd`)]
      : [scriptFileName]
  const matchers = fileNames.map((fileName) => createManagedCommandMatcher(fileName))
  return (command) => matchers.some((matcher) => matcher(command))
}

// Events whose Orca entries differ from the single entry this build writes; retired events always count.
async function scanManagedEntries(
  configPath: string,
  scriptPath: string
): Promise<ManagedEntryScan> {
  const isManagedCommand = createCursorManagedCommandMatcher()
  const scan: ManagedEntryScan = { events: [], outdated: false }
  // A missing or unreadable file has no Orca entries to repair.
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const hooks = raw === null ? {} : (parseHooksJsonText(raw)?.hooks ?? {})
  for (const [eventName, definitions] of Object.entries(hooks)) {
    const managed = Array.isArray(definitions)
      ? definitions.filter((definition) =>
          hookDefinitionHasManagedCommand(definition, isManagedCommand)
        )
      : []
    if (managed.length === 0) {
      continue
    }
    const event = CURSOR_EVENTS.find((candidate) => candidate === eventName)
    if (!event) {
      scan.outdated = true
      continue
    }
    const current = getManagedCommand(scriptPath, event)
    if (managed.length > 1 || managed[0].command !== current) {
      scan.events.push(event)
      scan.outdated = true
    }
  }
  return scan
}

export class CursorHookService {
  private removalGeneration = 0

  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedScript())
    await refreshWindowsCursorWrapperScripts(getManagedScriptPath())
    // Cursor desktop runs these entries without the CLI that gates install(); update only what Orca already owns.
    const scan = await scanManagedEntries(getConfigPath(), getManagedScriptPath())
    if (scan.outdated) {
      await this.install(scan.events, { onlyOwnedEvents: true })
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const config = readHooksJson(configPath)
    if (!config) {
      return {
        agent: 'cursor',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Cursor hooks.json'
      }
    }

    const missing: string[] = []
    let presentCount = 0
    const isManagedCommand = createCursorManagedCommandMatcher()
    for (const eventName of CURSOR_EVENTS) {
      const command = getManagedCommand(scriptPath, eventName)
      const definitions = Array.isArray(config.hooks?.[eventName]) ? config.hooks![eventName]! : []
      // Accept both Cursor's direct command and legacy nested Claude-shaped definitions.
      const hasCommand = definitions.some(
        (definition) =>
          definition.command === command ||
          (definition.hooks ?? []).some((hook) => hook.command === command) ||
          // A moved user-data path changes the registered path, not Orca's ownership.
          hookDefinitionHasManagedCommand(definition, isManagedCommand)
      )
      if (hasCommand) {
        presentCount += 1
      } else {
        missing.push(eventName)
      }
    }
    const managedHooksPresent = presentCount > 0
    let state: AgentHookInstallState
    let detail: string | null
    if (missing.length === 0) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail = `Managed hook missing for events: ${missing.join(', ')}`
    }
    return { agent: 'cursor', state, configPath, managedHooksPresent, detail }
  }

  async install(
    events: readonly CursorEvent[] = CURSOR_EVENTS,
    options: { onlyOwnedEvents?: boolean } = {}
  ): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const generation = this.removalGeneration
    const canPrepare =
      process.platform !== 'win32' ||
      (await readFile(configPath, 'utf8').then(
        (raw) => parseHooksJsonText(raw) !== null,
        isDefinitiveAbsence
      ))
    if (canPrepare && process.platform === 'win32') {
      await writeWindowsCursorWrapperScripts()
    }
    if (generation !== this.removalGeneration) {
      return this.getStatus()
    }
    // Read the current config after asynchronous publication so unrelated edits survive.
    const config = canPrepare ? readHooksJson(configPath) : null
    if (!config) {
      return {
        agent: 'cursor',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Cursor hooks.json'
      }
    }

    const nextHooks = { ...config.hooks }
    const managedEvents = new Set<string>(CURSOR_EVENTS)

    // Match filenames to catch older builds and moved user-data paths.
    const isManagedCommand = createCursorManagedCommandMatcher()

    // Remove managed hooks from retired events so upgrades stop invoking them.
    for (const [eventName, definitions] of Object.entries(nextHooks)) {
      if (managedEvents.has(eventName)) {
        continue
      }
      if (!Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand)
      const strippedTopLevelCommands = cleaned.filter(
        (definition) => !isManagedCommand(definition.command)
      )
      if (strippedTopLevelCommands.length === 0) {
        delete nextHooks[eventName]
      } else {
        nextHooks[eventName] = strippedTopLevelCommands
      }
    }

    for (const eventName of events) {
      const command = getManagedCommand(scriptPath, eventName)
      const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
      // The refresh scan read the file earlier; skip events the user has since cleared of Orca entries.
      if (
        options.onlyOwnedEvents &&
        !current.some((definition) => hookDefinitionHasManagedCommand(definition, isManagedCommand))
      ) {
        continue
      }
      const cleaned = removeManagedCommands(current, isManagedCommand).filter(
        (definition) => !isManagedCommand(definition.command)
      )
      // Cursor requires command directly on the definition.
      const definition: HookDefinition = buildManagedCommandDefinition(command)
      nextHooks[eventName] = [...cleaned, definition]
    }

    // Cursor requires version 1; preserve user-pinned versions.
    const nextConfig: Record<string, unknown> = { ...config, hooks: nextHooks }
    if (nextConfig.version === undefined) {
      nextConfig.version = 1
    }
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, nextConfig)
    return this.getStatus()
  }

  // Remote installs must match local hook behavior while using POSIX paths.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = `${remoteHome.replace(/\/$/, '')}/.cursor/hooks.json`
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/cursor-hook.sh`
    try {
      const config = await readHooksJsonRemote(sftp, remoteConfigPath)
      if (!config) {
        return {
          agent: 'cursor',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote Cursor hooks.json'
        }
      }

      const nextHooks = { ...config.hooks }
      const isManagedCommand = createManagedCommandMatcher('cursor-hook.sh')

      for (const eventName of CURSOR_EVENTS) {
        const command = getPosixManagedCommand(remoteScriptPath, eventName)
        const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
        // Remove both schema shapes so repeated installs converge on one entry.
        const cleaned = removeManagedCommands(current, isManagedCommand).filter(
          (definition) => !isManagedCommand(definition.command)
        )
        const definition: HookDefinition = buildManagedCommandDefinition(command)
        nextHooks[eventName] = [...cleaned, definition]
      }

      const nextConfig: Record<string, unknown> = { ...config, hooks: nextHooks }
      if (nextConfig.version === undefined) {
        nextConfig.version = 1
      }

      // Write the POSIX script before config so partial installs cannot reference a missing script.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      await writeHooksJsonRemote(sftp, remoteConfigPath, nextConfig)

      return {
        agent: 'cursor',
        state: 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (err) {
      return {
        agent: 'cursor',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: err instanceof Error ? err.message : String(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    this.removalGeneration += 1
    const configPath = getConfigPath()
    const config = readHooksJson(configPath)
    if (!config) {
      return {
        agent: 'cursor',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Cursor hooks.json'
      }
    }

    const nextHooks = { ...config.hooks }
    const isManagedCommand = createCursorManagedCommandMatcher()
    for (const [eventName, definitions] of Object.entries(nextHooks)) {
      if (!Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand).filter(
        (definition) => !isManagedCommand(definition.command)
      )
      if (cleaned.length === 0) {
        delete nextHooks[eventName]
      } else {
        nextHooks[eventName] = cleaned
      }
    }
    const nextConfig = { ...config, hooks: nextHooks }
    writeHooksJson(configPath, nextConfig)
    return this.getStatus()
  }
}

export const cursorHookService = new CursorHookService()
