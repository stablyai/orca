import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { editHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  COPILOT_CONFIG_KEYS,
  COPILOT_HOOKS,
  getPosixManagedCommand
} from './copilot-managed-hook-definitions'
import { getManagedScript } from './copilot-managed-script'

function getRemoteManagedHookDefinition(command: string): HookDefinition {
  return { type: 'command', bash: command, timeoutSec: 5 }
}

export async function installCopilotHooksRemote(
  sftp: SFTPWrapper,
  remoteHome: string
): Promise<AgentHookInstallStatus> {
  const home = remoteHome.replace(/\/$/, '')
  const remoteConfigPath = `${home}/.copilot/hooks/orca.json`
  const remoteScriptPath = `${home}/.orca/agent-hooks/copilot-hook.sh`

  try {
    return await editHooksJsonRemote<AgentHookInstallStatus>(
      sftp,
      remoteConfigPath,
      async (config) => {
        if (!config) {
          return {
            config: null,
            result: {
              agent: 'copilot',
              state: 'error',
              configPath: remoteConfigPath,
              managedHooksPresent: false,
              detail: 'Could not parse remote Copilot hooks/orca.json'
            }
          }
        }

        const nextHooks = { ...config.hooks }
        const isManagedCommand = createManagedCommandMatcher('copilot-hook.sh')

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

        for (const { configKey, eventName } of COPILOT_HOOKS) {
          const current = Array.isArray(nextHooks[configKey]) ? nextHooks[configKey] : []
          const cleaned = removeManagedCommands(current, isManagedCommand)
          nextHooks[configKey] = [
            ...cleaned,
            getRemoteManagedHookDefinition(getPosixManagedCommand(remoteScriptPath, eventName))
          ]
        }

        config.version = 1
        delete config.disableAllHooks
        config.hooks = nextHooks
        // SSH uses POSIX scripts on every local OS; publish the script before config can reference it.
        await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
        return {
          config,
          result: {
            agent: 'copilot',
            state: 'installed',
            configPath: remoteConfigPath,
            managedHooksPresent: true,
            detail: null
          }
        }
      }
    )
  } catch (err) {
    return {
      agent: 'copilot',
      state: 'error',
      configPath: remoteConfigPath,
      managedHooksPresent: false,
      detail: errorMessage(err)
    }
  }
}
