import type { ParseError } from 'jsonc-parser'
import { hooksJsonErrorStatus } from '../agent-hooks/installation/configuration/hooks-json-read'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '../../shared/errors/error-message'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { readTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine,
  buildWindowsHookCoordinateGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  applyDevinManagedHooks,
  DEVIN_EVENTS,
  getDevinConfigPath,
  getDevinManagedCommand,
  getDevinManagedScriptFileName,
  getDevinManagedScriptPath,
  getDevinPosixManagedScriptFileName,
  getDevinRemoteConfigPath,
  getDevinRemoteManagedCommand,
  getDevinWindowsPowerShellCommand,
  removeDevinManagedHooks
} from './hook-settings'
import {
  mergeHookInstallDetail,
  parseDevinHooksConfigText,
  readConfigFromOrcaOverlapDetail,
  readDevinHooksConfig,
  readDevinHooksSource,
  serializeDevinHooksConfig
} from './hook-config-json'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      // Refresh endpoint credentials for PTYs that outlive an Orca restart.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookCoordinateGuardLines(),
      buildWindowsAgentHookPostCommand('devin'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('devin'),
    // Refresh endpoint credentials for PTYs that outlive an Orca restart.
    // Keep endpoint-file races and parse errors out of agent transcripts.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Form encoding handles filesystem paths containing quotes or newlines; stdin and -K keep payloads and tokens off argv.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/devin',
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${ORCA_PANE_KEY}',
        'tabId=${ORCA_TAB_ID}',
        'worktreeId=${ORCA_WORKTREE_ID}',
        'env=${ORCA_AGENT_HOOK_ENV}',
        'version=${ORCA_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || spool_hook_event'
    }),
    'exit 0',
    ''
  ].join('\n')
}

function configError(configPath: string, errors: ParseError[]): AgentHookInstallStatus {
  return hooksJsonErrorStatus(
    'devin',
    configPath,
    'Could not parse Devin config.json',
    errors.length > 0
  )
}

export class DevinHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getDevinManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getDevinConfigPath()
    const scriptPath = getDevinManagedScriptPath()
    const errors: ParseError[] = []
    const config = readDevinHooksConfig(configPath, errors)
    if (!config) {
      return configError(configPath, errors)
    }

    const command = getDevinManagedCommand(scriptPath)
    const windowsPowerShell =
      process.platform === 'win32' ? getDevinWindowsPowerShellCommand(scriptPath) : undefined
    const missing: string[] = []
    let presentCount = 0
    let commandMatchedCount = 0
    for (const event of DEVIN_EVENTS) {
      const definitions = Array.isArray(config.hooks?.[event.eventName])
        ? config.hooks![event.eventName]!
        : []
      const hooks = definitions.flatMap((definition) => definition.hooks ?? [])
      const hasCommand = hooks.some((hook) => hook.command === command)
      const hasCurrentCommand = hooks.some(
        (hook) =>
          hook.command === command &&
          (windowsPowerShell === undefined || hook.powershell === windowsPowerShell)
      )
      if (hasCurrentCommand) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
      if (hasCommand) {
        commandMatchedCount += 1
      }
    }
    // Uninstall keys cleanup on this flag, so outdated entries must count even when they no longer satisfy installation.
    const managedHooksPresent = commandMatchedCount > 0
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
    return {
      agent: 'devin',
      state,
      configPath,
      managedHooksPresent,
      detail: mergeHookInstallDetail(detail, readConfigFromOrcaOverlapDetail(config))
    }
  }

  install(): AgentHookInstallStatus {
    const configPath = getDevinConfigPath()
    const scriptPath = getDevinManagedScriptPath()
    const errors: ParseError[] = []
    const source = readDevinHooksSource(configPath, errors)
    if (!source) {
      return configError(configPath, errors)
    }

    const command = getDevinManagedCommand(scriptPath)
    const nextConfig = applyDevinManagedHooks(
      source.config,
      command,
      getDevinManagedScriptFileName(),
      process.platform === 'win32' ? getDevinWindowsPowerShellCommand(scriptPath) : undefined
    )
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, nextConfig, {
      serialized: serializeDevinHooksConfig(source.text, nextConfig)
    })
    return this.getStatus()
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    // Remote hook scripts use POSIX syntax regardless of the local platform.
    const remoteConfigPath = getDevinRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getDevinPosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    try {
      const body = await readTextFileRemote(sftp, remoteConfigPath)
      const config =
        body === null ? {} : parseDevinHooksConfigText(body, 'remote Devin config.json')
      if (!config) {
        return {
          agent: 'devin',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote Devin config.json'
        }
      }

      const command = getDevinRemoteManagedCommand(remoteScriptPath)
      const nextConfig = applyDevinManagedHooks(config, command, remoteScriptFileName)

      // Publish the script before its config so partial installs cannot reference a missing script.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      await writeHooksJsonRemote(sftp, remoteConfigPath, nextConfig, {
        serialized: serializeDevinHooksConfig(body, nextConfig)
      })

      return {
        agent: 'devin',
        state: 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (err) {
      return {
        agent: 'devin',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: errorMessage(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getDevinConfigPath()
    const errors: ParseError[] = []
    const source = readDevinHooksSource(configPath, errors)
    if (!source) {
      return configError(configPath, errors)
    }
    const { config: nextConfig, changed } = removeDevinManagedHooks(
      source.config,
      getDevinManagedScriptFileName()
    )
    if (changed) {
      writeHooksJson(configPath, nextConfig, {
        serialized: serializeDevinHooksConfig(source.text, nextConfig)
      })
    }
    return this.getStatus()
  }
}

export const devinHookService = new DevinHookService()
