import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '../../shared/validation/plain-record'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  hooksJsonErrorStatus,
  parseHooksJson,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { readObservedFileSync } from '../filesystem/file-content-observation'
import {
  COPILOT_CONFIG_KEYS,
  COPILOT_HOOKS,
  definitionHasCurrentCommand,
  definitionHasStaleManagedCommand,
  definitionsChanged,
  getManagedCommand,
  getManagedHookDefinition,
  getPreviousWindowsManagedCommand
} from './copilot-managed-hook-definitions'
import {
  getManagedScript,
  getManagedScriptFileName,
  getManagedScriptPath
} from './copilot-managed-script'
import { installCopilotHooksRemote } from './copilot-remote-hook-install'

function getCopilotHome(): string {
  const fromEnv = process.env.COPILOT_HOME?.trim()
  return fromEnv ? fromEnv : join(homedir(), '.copilot')
}

function getConfigPath(): string {
  return join(getCopilotHome(), 'hooks', 'orca.json')
}

function getSettingsPath(): string {
  return join(getCopilotHome(), 'settings.json')
}

// Copilot tracks disabled hooks by command content, so rewriting commands would re-enable them.
function shouldPreserveExistingHooks(settingsPath: string): boolean {
  let raw: string
  try {
    raw = readObservedFileSync(settingsPath, 'utf-8')
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
  const { config } = parseHooksJson(raw)
  if (!config) {
    return true
  }
  const { disabledHooks } = config
  if (disabledHooks === undefined || disabledHooks === null) {
    return false
  }
  if (Array.isArray(disabledHooks)) {
    return disabledHooks.length > 0
  }
  if (isPlainRecord(disabledHooks)) {
    return Object.keys(disabledHooks).length > 0
  }
  return true
}

type PlannedCopilotHook = {
  configKey: string
  currentCommand: string
  effectiveCommand: string
  keepPrevious: boolean
}

function buildHookPlan(
  hooks: Record<string, HookDefinition[]> | undefined,
  scriptPath: string,
  preservePrevious?: boolean
): { entries: PlannedCopilotHook[]; preservePrevious: boolean } {
  const planned = COPILOT_HOOKS.map(({ configKey, eventName }) => {
    const currentCommand = getManagedCommand(scriptPath, eventName)
    const definitions = Array.isArray(hooks?.[configKey]) ? hooks[configKey] : []
    const previousCommand =
      definitions.length > 0 ? getPreviousWindowsManagedCommand(scriptPath, eventName) : null
    const hasPrevious =
      previousCommand !== null &&
      definitions.some((definition) => definitionHasCurrentCommand(definition, previousCommand))
    return { configKey, currentCommand, previousCommand, hasPrevious }
  })
  const shouldPreserve =
    planned.some((entry) => entry.hasPrevious) &&
    (preservePrevious ?? shouldPreserveExistingHooks(getSettingsPath()))
  return {
    preservePrevious: shouldPreserve,
    entries: planned.map(({ configKey, currentCommand, previousCommand, hasPrevious }) => {
      const keepPrevious = shouldPreserve && hasPrevious && previousCommand !== null
      return {
        configKey,
        currentCommand,
        effectiveCommand: keepPrevious ? previousCommand : currentCommand,
        keepPrevious
      }
    })
  }
}

const PARSE_ERROR_DETAIL = 'Could not parse Copilot hooks/orca.json'

export class CopilotHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    return this.readStatus()
  }

  private readStatus(preservePrevious?: boolean): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('copilot', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const isManagedCommand = createManagedCommandMatcher(getManagedScriptFileName())
    const { entries } = buildHookPlan(config.hooks, scriptPath, preservePrevious)
    const missing: string[] = []
    let presentCount = 0
    let staleManagedPresent = false
    const commandByConfigKey = new Map<string, string>()
    for (const { configKey, effectiveCommand } of entries) {
      commandByConfigKey.set(configKey, effectiveCommand)
      const definitions = Array.isArray(config.hooks?.[configKey]) ? config.hooks![configKey]! : []
      const hasCurrentCommand = definitions.some((definition) =>
        definitionHasCurrentCommand(definition, effectiveCommand)
      )
      if (hasCurrentCommand) {
        presentCount += 1
      } else {
        missing.push(configKey)
      }
    }
    for (const [configKey, definitions] of Object.entries(config.hooks ?? {})) {
      if (!Array.isArray(definitions)) {
        continue
      }
      const currentCommand = commandByConfigKey.get(configKey) ?? null
      staleManagedPresent =
        staleManagedPresent ||
        definitions.some((definition) =>
          definitionHasStaleManagedCommand(definition, currentCommand, isManagedCommand)
        )
    }

    const managedHooksPresent = presentCount > 0 || staleManagedPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (config.disableAllHooks === true && managedHooksPresent) {
      state = 'partial'
      detail = 'Managed Copilot hook file is disabled'
    } else if (staleManagedPresent) {
      state = 'partial'
      detail = 'Managed Copilot hook file contains stale entries'
    } else if (missing.length === 0) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0 && !staleManagedPresent) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail = `Managed hook missing for events: ${missing.join(', ')}`
    }
    return { agent: 'copilot', state, configPath, managedHooksPresent, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('copilot', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const nextHooks = { ...config.hooks }
    const isManagedCommand = createManagedCommandMatcher(getManagedScriptFileName())
    const { entries, preservePrevious } = buildHookPlan(nextHooks, scriptPath)

    for (const [configKey, definitions] of Object.entries(nextHooks)) {
      if (COPILOT_CONFIG_KEYS.has(configKey) || !Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand)
      if (cleaned.length === 0) {
        delete nextHooks[configKey]
      } else {
        nextHooks[configKey] = cleaned
      }
    }

    for (const { configKey, currentCommand, effectiveCommand, keepPrevious } of entries) {
      const current = Array.isArray(nextHooks[configKey]) ? nextHooks[configKey] : []
      if (keepPrevious) {
        const isOtherManagedCommand = Object.assign(
          (command: string | undefined) =>
            command !== effectiveCommand && isManagedCommand(command),
          { execForm: isManagedCommand.execForm }
        )
        nextHooks[configKey] = removeManagedCommands(current, isOtherManagedCommand)
        continue
      }
      const cleaned = removeManagedCommands(current, isManagedCommand)
      nextHooks[configKey] = [...cleaned, getManagedHookDefinition(currentCommand)]
    }

    config.version = 1
    delete config.disableAllHooks
    config.hooks = nextHooks
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, config)
    return this.readStatus(preservePrevious)
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return installCopilotHooksRemote(sftp, remoteHome)
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    if (!existsSync(configPath)) {
      return this.getStatus()
    }
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('copilot', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const nextHooks = { ...config.hooks }
    const isManagedCommand = createManagedCommandMatcher(getManagedScriptFileName())
    let changed = false
    for (const [eventName, definitions] of Object.entries(nextHooks)) {
      if (!Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand)
      changed = changed || definitionsChanged(definitions, cleaned)
      if (cleaned.length === 0) {
        delete nextHooks[eventName]
      } else {
        nextHooks[eventName] = cleaned
      }
    }
    if (!changed) {
      return this.getStatus()
    }
    config.hooks = nextHooks
    writeHooksJson(configPath, config)
    return this.getStatus()
  }
}

export const copilotHookService = new CopilotHookService()
