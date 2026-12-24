import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  hooksJsonErrorStatus,
  readHooksJson,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  COPILOT_CONFIG_KEYS,
  COPILOT_HOOKS,
  definitionHasCurrentCommand,
  definitionHasStaleManagedCommand,
  definitionsChanged,
  getManagedCommand,
  getManagedHookDefinition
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

// Copilot tracks disabled hooks by command content, so rewriting commands would re-enable them.
function hasDisabledCopilotHooks(): boolean {
  const settings = readHooksJson(join(getCopilotHome(), 'settings.json'))
  const disabled = settings?.disabledHooks
  return !settings || (disabled !== undefined && (!Array.isArray(disabled) || disabled.length > 0))
}

const PARSE_ERROR_DETAIL = 'Could not parse Copilot hooks/orca.json'

export class CopilotHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('copilot', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const isManagedCommand = createManagedCommandMatcher(getManagedScriptFileName())
    const missing: string[] = []
    let presentCount = 0
    let staleManagedPresent = false
    const commandByConfigKey = new Map<string, readonly string[]>()
    for (const { configKey, eventName } of COPILOT_HOOKS) {
      const commands = [
        getManagedCommand(scriptPath, eventName),
        getManagedCommand(scriptPath, eventName, true)
      ]
      commandByConfigKey.set(configKey, commands)
      const definitions = Array.isArray(config.hooks?.[configKey]) ? config.hooks![configKey]! : []
      const hasCurrentCommand = definitions.some((definition) =>
        commands.some((command) => definitionHasCurrentCommand(definition, command))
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
      const currentCommands = commandByConfigKey.get(configKey)
      const isStaleManaged = (command: string | undefined) =>
        isManagedCommand(command) && !currentCommands?.includes(command ?? '')
      staleManagedPresent =
        staleManagedPresent ||
        definitions.some((definition) =>
          definitionHasStaleManagedCommand(definition, null, isStaleManaged)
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

    let preserveSlash: boolean | undefined
    for (const { configKey, eventName } of COPILOT_HOOKS) {
      const current = Array.isArray(nextHooks[configKey]) ? nextHooks[configKey] : []
      const command = getManagedCommand(scriptPath, eventName)
      const slashCommand = getManagedCommand(scriptPath, eventName, true)
      if (
        slashCommand !== command &&
        current.some((definition) => definitionHasCurrentCommand(definition, slashCommand)) &&
        (preserveSlash ??= hasDisabledCopilotHooks())
      ) {
        const isOtherManaged = Object.assign(
          (candidate: string | undefined) =>
            candidate !== slashCommand && isManagedCommand(candidate),
          { execForm: isManagedCommand.execForm }
        )
        nextHooks[configKey] = removeManagedCommands(current, isOtherManaged)
        continue
      }
      const cleaned = removeManagedCommands(current, isManagedCommand)
      nextHooks[configKey] = [...cleaned, getManagedHookDefinition(command)]
    }

    config.version = 1
    delete config.disableAllHooks
    config.hooks = nextHooks
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, config)
    return this.getStatus()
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
