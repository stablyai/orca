import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildZenExtensionSource,
  getZenManagedExtensionPath,
  getZenManagedScriptPath,
  getZenRemoteManagedExtensionPath,
  getZenRemoteManagedScriptPath,
  isZenManagedExtension
} from './hook-settings'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('zen'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('zen'),
    // Reload live coordinates for PTYs surviving an Orca restart; a source-file race must stay fail-open.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Spool a failed post and never block the agent on the transport.
    ...buildPosixAgentHookPostCommand('zen').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

function buildStatus(detail: string | null = null): AgentHookInstallStatus {
  const extensionPath = getZenManagedExtensionPath()
  const scriptPath = getZenManagedScriptPath()
  const scriptPresent = existsSync(scriptPath)
  const source = readExtensionSource(extensionPath)
  if (source === null) {
    return {
      agent: 'zen',
      state: 'error',
      configPath: extensionPath,
      managedHooksPresent: false,
      detail: detail ?? 'Could not read Orca managed ZenAgent extension'
    }
  }
  if (source === '') {
    return {
      agent: 'zen',
      state: 'not_installed',
      configPath: extensionPath,
      managedHooksPresent: false,
      detail
    }
  }
  if (!isZenManagedExtension(source)) {
    return {
      agent: 'zen',
      state: 'partial',
      configPath: extensionPath,
      managedHooksPresent: false,
      detail:
        detail ??
        `${extensionPath} exists and is not Orca's; left untouched so a hand-written bridge keeps working`
    }
  }
  const state: AgentHookInstallState = scriptPresent ? 'installed' : 'partial'
  return {
    agent: 'zen',
    state,
    configPath: extensionPath,
    additionalConfigPaths: [scriptPath],
    managedHooksPresent: true,
    detail: scriptPresent
      ? detail
      : (detail ?? `Managed hook script is missing at ${scriptPath}; reinstall to rewrite it`)
  }
}

function readExtensionSource(path: string): string | null {
  if (!existsSync(path)) {
    return ''
  }
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return null
  }
}

function writeExtensionSource(path: string, source: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  // ZenAgent imports every `.py` here on start, so publish a completed module by rename: rewriting
  // the live path in place lets a concurrent import read half a file.
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, source, 'utf-8')
  try {
    renameSync(temporary, path)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // A leftover temp file is harmless: it is not `.py`.
    }
    throw error
  }
}

export class ZenHookService {
  getStatus(): AgentHookInstallStatus {
    return buildStatus()
  }

  // ZenAgent has no hooks config to merge: the extension is the whole integration, so a write is
  // an install and the status read decides what actually landed.
  install(): AgentHookInstallStatus {
    const current = buildStatus()
    // A hand-written bridge at the managed path is the user's, and an unreadable file is unknown:
    // refuse before writing either file, the same way the remote installer does, instead of
    // reporting an install that replaced it. A managed module whose script went missing is ours.
    if (
      current.state === 'error' ||
      (current.state === 'partial' && !current.managedHooksPresent)
    ) {
      return current
    }
    const scriptPath = getZenManagedScriptPath()
    const extensionPath = getZenManagedExtensionPath()
    writeManagedScript(scriptPath, getManagedScript())
    try {
      writeExtensionSource(extensionPath, buildZenExtensionSource(scriptPath))
    } catch (error) {
      return {
        agent: 'zen',
        state: 'error',
        configPath: extensionPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
    return {
      agent: 'zen',
      state: 'installed',
      configPath: extensionPath,
      additionalConfigPaths: [scriptPath],
      managedHooksPresent: true,
      detail: null
    }
  }

  // ZenAgent imports the module every start, so an upgrade only has to refresh the script beside it.
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getZenManagedScriptPath(), getManagedScript())
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteScriptPath = getZenRemoteManagedScriptPath(remoteHome)
    const remoteExtensionPath = getZenRemoteManagedExtensionPath(remoteHome)
    try {
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      const existing = await readTextFileRemote(sftp, remoteExtensionPath)
      if (existing !== null && existing !== '' && !isZenManagedExtension(existing)) {
        return {
          agent: 'zen',
          state: 'partial',
          configPath: remoteExtensionPath,
          managedHooksPresent: false,
          detail: `${remoteExtensionPath} exists and is not Orca's; left untouched`
        }
      }
      await writeTextFileRemoteAtomic(
        sftp,
        remoteExtensionPath,
        buildZenExtensionSource(remoteScriptPath)
      )
      return {
        agent: 'zen',
        state: 'installed',
        configPath: remoteExtensionPath,
        additionalConfigPaths: [remoteScriptPath],
        managedHooksPresent: true,
        detail: null
      }
    } catch (error) {
      return {
        agent: 'zen',
        state: 'error',
        configPath: remoteExtensionPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const extensionPath = getZenManagedExtensionPath()
    const source = readExtensionSource(extensionPath)
    if (source && isZenManagedExtension(source)) {
      try {
        unlinkSync(extensionPath)
      } catch {
        return buildStatus(`Could not remove ${extensionPath}`)
      }
    }
    return buildStatus()
  }
}

export const zenHookService = new ZenHookService()
