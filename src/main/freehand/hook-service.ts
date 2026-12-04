import { existsSync, readFileSync } from 'node:fs'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  applyFreehandManagedHooks,
  inspectFreehandHooks,
  removeFreehandManagedHooks
} from './hook-config'
import {
  FREEHAND_HOOK_EVENTS,
  getFreehandConfigPath,
  getFreehandManagedCommand,
  getFreehandManagedScriptFileName,
  getFreehandManagedScriptPath,
  getFreehandPosixManagedScriptFileName,
  getFreehandRemoteConfigPath,
  getFreehandRemoteManagedCommand
} from './hook-settings'

export function buildFreehandManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal',
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%ORCA_AGENT_HOOK_ENDPOINT%" 2>nul',
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('freehand'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Drain stdin first so Freehand never blocks writing a large command payload to the pipe.
    ...buildPosixHookPayloadCapture(),
    // Stay a silent no-op outside Orca panes.
    'if [ -z "$ORCA_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    ...buildPosixHookSpoolLines('freehand'),
    // Refresh endpoint credentials for PTYs surviving an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    'orca_post_freehand_event() {',
    ...buildPosixAgentHookPostCommand('freehand').map((line) => `  ${line}`),
    '}',
    // pre_bash is blocking in Freehand: detach POST with closed pipes so tool execution never stalls.
    'case "$payload" in',
    '  *\'"event": "pre_bash"\'*|*\'"event":"pre_bash"\'*)',
    '    (orca_post_freehand_event </dev/null >/dev/null 2>&1 || spool_hook_event) </dev/null >/dev/null 2>&1 &',
    '    ;;',
    '  *)',
    '    orca_post_freehand_event >/dev/null 2>&1 || spool_hook_event',
    '    ;;',
    'esac',
    'exit 0',
    ''
  ].join('\n')
}

function readConfigObject(configPath: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(configPath, 'utf-8').trim()
    if (!raw) {
      return {}
    }
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : null
  } catch (error) {
    return isDefinitiveAbsence(error) ? {} : null
  }
}

function parseConfigObject(raw: string | null): Record<string, unknown> | null {
  if (raw === null || raw.trim() === '') {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

export class FreehandHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getFreehandConfigPath()
    const scriptPath = getFreehandManagedScriptPath()
    const config = readConfigObject(configPath)
    if (config === null) {
      return {
        agent: 'freehand',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Freehand config.json'
      }
    }
    const scriptPresent = existsSync(scriptPath)
    const managedCommand = getFreehandManagedCommand(scriptPath)
    const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
    const inspection = inspectFreehandHooks(config, FREEHAND_HOOK_EVENTS, managedCommand, isManaged)
    const managedHooksPresent = inspection.hasManagedEntries || scriptPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (inspection.managedCount === FREEHAND_HOOK_EVENTS.length && scriptPresent) {
      state = 'installed'
      detail = null
    } else if (
      !inspection.hasManagedEntries &&
      inspection.missing.length === FREEHAND_HOOK_EVENTS.length
    ) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      const parts: string[] = []
      if (inspection.hasManagedEntries && !scriptPresent) {
        parts.push('Managed hook script missing')
      }
      if (inspection.outdated.length > 0) {
        parts.push(`Managed hook command outdated for events: ${inspection.outdated.join(', ')}`)
      }
      if (inspection.missing.length > 0) {
        parts.push(`Managed hook missing for events: ${inspection.missing.join(', ')}`)
      }
      detail = parts.join('; ')
    }
    return { agent: 'freehand', state, configPath, managedHooksPresent, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getFreehandConfigPath()
    const scriptPath = getFreehandManagedScriptPath()
    const config = readConfigObject(configPath)
    if (config === null) {
      return {
        agent: 'freehand',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Freehand config.json'
      }
    }
    // Write the script before config.json so interrupted installs cannot point at a missing file.
    writeManagedScript(scriptPath, buildFreehandManagedScript())
    const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
    const edited = applyFreehandManagedHooks(
      config,
      FREEHAND_HOOK_EVENTS,
      getFreehandManagedCommand(scriptPath),
      isManaged
    )
    if (edited.changed) {
      writeHooksJson(configPath, edited.config, { defaultMode: 0o600 })
    }
    return this.getStatus()
  }

  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(
      getFreehandManagedScriptPath(),
      buildFreehandManagedScript()
    )
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getFreehandRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getFreehandPosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    try {
      const body = await readTextFileRemote(sftp, remoteConfigPath)
      const config = parseConfigObject(body)
      if (config === null) {
        return {
          agent: 'freehand',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote Freehand config.json'
        }
      }
      await writeManagedScriptRemote(sftp, remoteScriptPath, buildFreehandManagedScript('posix'))
      const isManaged = createManagedCommandMatcher(remoteScriptFileName)
      const edited = applyFreehandManagedHooks(
        config,
        FREEHAND_HOOK_EVENTS,
        getFreehandRemoteManagedCommand(remoteScriptPath),
        isManaged
      )
      if (edited.changed) {
        const written = await writeTextFileRemoteAtomic(
          sftp,
          remoteConfigPath,
          `${JSON.stringify(edited.config, null, 2)}\n`,
          { computedFrom: body }
        )
        if (!written) {
          return {
            agent: 'freehand',
            state: 'error',
            configPath: remoteConfigPath,
            managedHooksPresent: false,
            detail: 'Remote Freehand config.json changed during install. Retry the install.'
          }
        }
      }
      return {
        agent: 'freehand',
        state: 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (error) {
      return {
        agent: 'freehand',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getFreehandConfigPath()
    const config = readConfigObject(configPath)
    if (config === null) {
      return {
        agent: 'freehand',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Freehand config.json'
      }
    }
    const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
    const removed = removeFreehandManagedHooks(config, isManaged)
    if (removed.changed) {
      writeHooksJson(configPath, removed.config, { defaultMode: 0o600 })
    }
    return this.getStatus()
  }
}

export const freehandHookService = new FreehandHookService()
