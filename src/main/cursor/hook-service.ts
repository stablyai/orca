import {
  hookEventList,
  hooksObject,
  refusedHookInstall
} from '../agent-hooks/installation/configuration/hook-settings-shape'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  buildManagedCommandDefinition,
  type HookDefinition
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  hasNonEmptySiblingArgs,
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  parseHooksJsonText,
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  withoutManagedHooks,
  writeHooksJson
} from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { editHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { CURSOR_EVENTS, type CursorEvent } from './hook-events'
import {
  getManagedCommand,
  getManagedScript,
  getPosixShellManagedCommand,
  getWindowsPromptWrapperScript,
  getWindowsPromptWrapperScriptPath,
  hasStaleManagedCursorCommand,
  isCursorManagedCommand,
  stripManagedCursorHookEntries
} from './hook-script'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { errorMessage } from '../../shared/errors/error-message'

function getConfigPath(): string {
  return join(homedir(), '.cursor', 'hooks.json')
}

function getManagedScriptFileName(): string {
  return process.platform === 'win32' ? 'cursor-hook.cmd' : 'cursor-hook.sh'
}

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(getManagedScriptFileName())
}

// Managed hooks on events outside this set are retired; strip them so upgrades stop invoking them.
const MANAGED_CURSOR_EVENTS: ReadonlySet<string> = new Set(CURSOR_EVENTS)

type ManagedEntryScan = { events: CursorEvent[]; outdated: boolean }

// Events whose Orca entries differ from the single entry this build writes; retired events always count.
async function scanManagedEntries(
  configPath: string,
  scriptPath: string
): Promise<ManagedEntryScan> {
  const scan: ManagedEntryScan = { events: [], outdated: false }
  // A missing or unreadable file has no Orca entries to repair.
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const hooks = raw === null ? {} : (parseHooksJsonText(raw)?.hooks ?? {})
  for (const [eventName, definitions] of Object.entries(hooks)) {
    const managed = Array.isArray(definitions)
      ? definitions.filter((definition) =>
          hookDefinitionHasManagedCommand(definition, isCursorManagedCommand)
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

const PARSE_ERROR_DETAIL = 'Could not parse Cursor hooks.json'

export class CursorHookService {
  async refreshManagedScripts(): Promise<void> {
    const scriptPath = getManagedScriptPath()
    if (process.platform === 'win32' && (await scriptStillExists(scriptPath))) {
      await restoreManagedScript(
        getWindowsPromptWrapperScriptPath(scriptPath),
        getWindowsPromptWrapperScript()
      )
    }
    await refreshManagedScriptIfPresent(scriptPath, getManagedScript())
    // Cursor desktop runs these entries without the CLI that gates install(); update only what Orca already owns.
    const scan = await scanManagedEntries(getConfigPath(), scriptPath)
    if (scan.outdated) {
      this.install(scan.events, { onlyOwnedEvents: true })
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('cursor', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const expectedByEvent = new Map<string, string>(
      CURSOR_EVENTS.map((eventName) => [eventName, getManagedCommand(scriptPath, eventName)])
    )
    const missing: string[] = []
    let presentCount = 0
    for (const [eventName, command] of expectedByEvent) {
      const definitions = Array.isArray(config.hooks?.[eventName]) ? config.hooks![eventName]! : []
      // Accept both Cursor's direct command and legacy nested Claude-shaped definitions.
      const hasCommand = definitions.some(
        (definition) =>
          isPlainRecord(definition) &&
          ((!hasNonEmptySiblingArgs(definition) && definition.command === command) ||
            (Array.isArray(definition.hooks) &&
              definition.hooks.some(
                (hook) =>
                  isPlainRecord(hook) && !hasNonEmptySiblingArgs(hook) && hook.command === command
              )))
      )
      if (hasCommand) {
        presentCount += 1
      } else {
        missing.push(eventName)
      }
    }
    const staleManagedPresent = hasStaleManagedCursorCommand(config.hooks ?? {}, expectedByEvent)
    const managedHooksPresent = presentCount > 0 || staleManagedPresent
    if (missing.length === 0 && !staleManagedPresent) {
      return { agent: 'cursor', state: 'installed', configPath, managedHooksPresent, detail: null }
    }
    if (!managedHooksPresent) {
      return {
        agent: 'cursor',
        state: 'not_installed',
        configPath,
        managedHooksPresent,
        detail: null
      }
    }
    const detail =
      missing.length > 0
        ? `Managed hook missing for events: ${missing.join(', ')}`
        : 'Stale managed hook entries need cleanup'
    return { agent: 'cursor', state: 'partial', configPath, managedHooksPresent, detail }
  }

  install(
    events: readonly CursorEvent[] = CURSOR_EVENTS,
    options: { onlyOwnedEvents?: boolean } = {}
  ): AgentHookInstallStatus {
    const configPath = getConfigPath()
    try {
      return this.addHooks(configPath, events, options)
    } catch (error) {
      return refusedHookInstall('cursor', configPath, error)
    }
  }

  private addHooks(
    configPath: string,
    events: readonly CursorEvent[],
    options: { onlyOwnedEvents?: boolean }
  ): AgentHookInstallStatus {
    const scriptPath = getManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('cursor', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const nextHooks = { ...hooksObject(config.hooks) }
    const strippedRetired = stripManagedCursorHookEntries(nextHooks, MANAGED_CURSOR_EVENTS)
    let wroteEvent = false

    for (const eventName of events) {
      const command = getManagedCommand(scriptPath, eventName)
      const current = hookEventList(nextHooks, eventName)
      // The refresh scan read the file earlier; skip events the user has since cleared of Orca entries.
      if (
        options.onlyOwnedEvents &&
        !current.some((definition) =>
          hookDefinitionHasManagedCommand(definition, isCursorManagedCommand)
        )
      ) {
        continue
      }
      const cleaned = removeManagedCommands(current, isCursorManagedCommand)
      // Cursor requires command directly on the definition.
      const definition: HookDefinition = buildManagedCommandDefinition(command)
      nextHooks[eventName] = [...cleaned, definition]
      wroteEvent = true
    }

    if (options.onlyOwnedEvents && !wroteEvent && !strippedRetired) {
      return this.getStatus()
    }

    // Cursor requires version 1; preserve user-pinned versions.
    const nextConfig: Record<string, unknown> = { ...config, hooks: nextHooks }
    if (nextConfig.version === undefined) {
      nextConfig.version = 1
    }
    if (!options.onlyOwnedEvents || wroteEvent) {
      const scripts: [string, string][] = [[scriptPath, getManagedScript()]]
      if (process.platform === 'win32') {
        scripts.push([
          getWindowsPromptWrapperScriptPath(scriptPath),
          getWindowsPromptWrapperScript()
        ])
      }
      for (const [path, content] of scripts) {
        writeManagedScript(path, content)
      }
    }
    writeHooksJson(configPath, nextConfig)
    return this.getStatus()
  }

  // Remote installs must match local hook behavior while using POSIX paths.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = `${remoteHome.replace(/\/$/, '')}/.cursor/hooks.json`
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/cursor-hook.sh`
    try {
      return await editHooksJsonRemote<AgentHookInstallStatus>(
        sftp,
        remoteConfigPath,
        async (config) => {
          if (!config) {
            const detail = 'Could not parse remote Cursor hooks.json'
            return {
              config: null,
              result: hooksJsonErrorStatus('cursor', remoteConfigPath, detail)
            }
          }

          const nextHooks = { ...hooksObject(config.hooks) }
          stripManagedCursorHookEntries(nextHooks, MANAGED_CURSOR_EVENTS)

          for (const eventName of CURSOR_EVENTS) {
            const command = getPosixShellManagedCommand(remoteScriptPath, eventName)
            const current = hookEventList(nextHooks, eventName)
            // Remove both schema shapes so repeated installs converge on one entry.
            const cleaned = removeManagedCommands(current, isCursorManagedCommand)
            const definition: HookDefinition = buildManagedCommandDefinition(command)
            nextHooks[eventName] = [...cleaned, definition]
          }

          const nextConfig: Record<string, unknown> = { ...config, hooks: nextHooks }
          if (nextConfig.version === undefined) {
            nextConfig.version = 1
          }

          // Write the POSIX script before config so partial installs cannot reference a missing script.
          await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
          return {
            config: nextConfig,
            result: {
              agent: 'cursor',
              state: 'installed',
              configPath: remoteConfigPath,
              managedHooksPresent: true,
              detail: null
            }
          }
        }
      )
    } catch (err) {
      return hooksJsonErrorStatus('cursor', remoteConfigPath, errorMessage(err))
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const { config, raw, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('cursor', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const next = withoutManagedHooks(config, raw, isCursorManagedCommand)
    if (next) {
      writeHooksJson(configPath, next)
    }
    return this.getStatus()
  }
}

export const cursorHookService = new CursorHookService()
