import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import {
  readHooksJsonRemote,
  writeHooksJsonRemote
} from '../../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../../agent-hooks/installation/scripts/managed-script-write-remote'
import { removeClaudeAgentViewRemote } from '../agent-view/agent-view-install'
import { getPosixManagedEventHook } from './claude-managed-event-hook'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  applyManagedHooks,
  getPosixManagedScriptFileName,
  getPosixStatusLineScriptFileName,
  getRemoteConfigPath,
  removeManagedHooks,
  removeManagedStatusLine,
  type ClaudeCompatibleHookSettings
} from './hook-settings'

export function createRemoteClaudeHooks(
  options: {
    agent: AgentHookInstallStatus['agent']
    displayName: string
    settings: ClaudeCompatibleHookSettings
  },
  script: () => string
) {
  const scriptName = getPosixManagedScriptFileName(options.settings)
  const paths = (home: string) => ({
    configPath: getRemoteConfigPath(home, options.settings),
    scriptPath: `${home.replace(/\/$/, '')}/.orca/agent-hooks/${scriptName}`
  })

  async function install(
    sftp: SFTPWrapper,
    home: string,
    plan: ClaudeManagedHookPlan
  ): Promise<AgentHookInstallStatus> {
    const { configPath, scriptPath } = paths(home)
    try {
      const config = await readHooksJsonRemote(sftp, configPath)
      if (!config) {
        throw new Error(`Could not parse remote ${options.displayName} settings.json`)
      }

      const nextConfig = applyManagedHooks(
        config,
        (eventName) => getPosixManagedEventHook(eventName, scriptPath),
        scriptName,
        plan,
        true
      )
      // Publish scripts before settings can reference them.
      await writeManagedScriptRemote(sftp, scriptPath, script())
      await writeHooksJsonRemote(sftp, configPath, nextConfig)
      if (options.agent === 'claude') {
        await removeClaudeAgentViewRemote(sftp, configPath).catch((error: unknown) => {
          console.warn('[agent-hooks] Remote Claude agent view migration failed', error)
        })
      }

      return {
        agent: options.agent,
        state: 'installed',
        configPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (error) {
      return {
        agent: options.agent,
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  function strip(config: HooksConfig): { config: HooksConfig; changed: boolean } {
    const hooks = removeManagedHooks(config, scriptName)
    const statusLine = removeManagedStatusLine(
      hooks.changed ? hooks.config : config,
      getPosixStatusLineScriptFileName(options.settings)
    )
    return { config: statusLine.config, changed: hooks.changed || statusLine.changed }
  }

  return { paths, install, strip, ownsScript: (contents: string) => contents === script() }
}
