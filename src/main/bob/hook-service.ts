import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  withoutManagedHooks,
  writeHooksJson
} from '../agent-hooks/installation/configuration/hooks-json-write'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { readTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  hooksJsonErrorStatus,
  parseHooksJsonText,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  applyBobManagedHooks,
  BOB_EVENTS,
  getBobConfigPath,
  getBobManagedCommand,
  getBobManagedScriptFileName,
  getBobManagedScriptPath,
  getBobPosixManagedScriptFileName,
  getBobRemoteConfigPath,
  getBobRemoteManagedCommand
} from './hook-settings'

const PARSE_ERROR_DETAIL = 'Could not parse Bob settings.json'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      // Delayed expansion corrupts literal ! characters in paths and hook coordinates.
      'setlocal DisableDelayedExpansion',
      // Refresh endpoint credentials for PTYs that outlive an Orca restart.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('bob'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('bob'),
    // Why: endpoint file holds the live port/token; PTYs that outlive an Orca restart carry stale env, so source it to reach the new server (else PTY env).
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...buildPosixAgentHookPostCommand('bob').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

export class BobHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getBobManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getBobConfigPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('bob', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    // Why: report `partial` when only some managed events are registered, so the sidebar shows a degraded install instead of a false `installed`.
    const command = getBobManagedCommand(getBobManagedScriptPath())
    const missing: string[] = []
    let presentCount = 0
    for (const eventName of BOB_EVENTS) {
      const definitions = Array.isArray(config.hooks?.[eventName]) ? config.hooks![eventName]! : []
      const hasCommand = definitions.some((definition) =>
        (definition.hooks ?? []).some((hook) => hook.command === command)
      )
      if (hasCommand) {
        presentCount += 1
      } else {
        missing.push(eventName)
      }
    }

    let state: AgentHookInstallState
    let detail: string | null
    if (presentCount === 0) {
      state = 'not_installed'
      detail = null
    } else if (config.disableGlobalHooks === true) {
      // Why: Bob 2.0.2+ `/hooks` can switch every global hook off; the entries stay in the file,
      // so presence alone would claim an install Bob ignores.
      state = 'partial'
      detail = 'Bob ignores global hooks while disableGlobalHooks is true (toggle with /hooks)'
    } else if (missing.length === 0) {
      state = 'installed'
      detail = null
    } else {
      state = 'partial'
      detail = `Managed hook missing for events: ${missing.join(', ')}`
    }
    return {
      agent: 'bob',
      state,
      configPath,
      managedHooksPresent: presentCount > 0,
      detail
    }
  }

  install(): AgentHookInstallStatus {
    const configPath = getBobConfigPath()
    const scriptPath = getBobManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('bob', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const nextConfig = applyBobManagedHooks(config, getBobManagedCommand(scriptPath))
    // Why: write the script first so a mid-install failure never leaves settings.json pointing at a missing file.
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, nextConfig)
    return this.getStatus()
  }

  // Why: install the Bob hook on the remote box (SFTP handle + resolved remote $HOME); POSIX-only by design.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getBobRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getBobPosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    // Why: SFTP I/O fails far more often than local fs; wrap the flow so failures surface as a structured error, not an unhandled rejection.
    try {
      const body = await readTextFileRemote(sftp, remoteConfigPath)
      const config = body === null ? {} : parseHooksJsonText(body)
      if (config === null) {
        return {
          agent: 'bob',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote Bob settings.json'
        }
      }

      const nextConfig = applyBobManagedHooks(
        config,
        getBobRemoteManagedCommand(remoteScriptPath),
        remoteScriptFileName
      )
      // Why: SSH remotes use POSIX `.sh` hooks even when Orca runs on Windows; never derive remote script syntax from local OS.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      await writeHooksJsonRemote(sftp, remoteConfigPath, nextConfig)

      return {
        agent: 'bob',
        state: 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (err) {
      return {
        agent: 'bob',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: err instanceof Error ? err.message : String(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getBobConfigPath()
    const { config, raw, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('bob', configPath, PARSE_ERROR_DETAIL, unparsable)
    }
    const next = withoutManagedHooks(
      config,
      raw,
      createManagedCommandMatcher(getBobManagedScriptFileName())
    )
    if (next) {
      writeHooksJson(configPath, next)
    }
    return this.getStatus()
  }
}

export const bobHookService = new BobHookService()
