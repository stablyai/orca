import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  buildWindowsHookEnvironmentGuardLines,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_HOOK_STDIN_DRAIN_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  applyCodaManagedHooks,
  parseCodaHooksTable,
  removeCodaManagedHooks,
  type CodaHooksTable
} from './hook-config'
import { handlerCommand } from './hook-config'

import {
  getCodaConfigPath,
  getCodaManagedCommand,
  getCodaManagedScriptFileName,
  getCodaManagedScriptPath,
  getCodaPosixManagedScriptFileName,
  getCodaRemoteConfigPath,
  getCodaRemoteManagedCommand,
  CODA_HOOK_EVENTS
} from './hook-settings'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    // Windows stdin is drained or null; post CODA_HOOK_PAYLOAD through a temp file instead.
    const payloadFile = '%ORCA_CODA_PAYLOAD_FILE%'
    return [
      '@echo off',
      // Delayed expansion keeps JSON quotes and & out of cmd parsing.
      'setlocal EnableDelayedExpansion',
      // Refresh endpoint credentials for PTYs surviving an Orca restart.
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%ORCA_AGENT_HOOK_ENDPOINT%" 2>nul',
      // Guard before reading: abandoned Windows stdin can hang forever outside Orca (#11549).
      ...buildWindowsHookEnvironmentGuardLines(),
      // Drain gated input before every exit path so coda cannot block mid-write.
      `if "%CODA_HOOK_EVENT%"=="PreToolUse" ${WINDOWS_HOOK_STDIN_DRAIN_COMMAND}`,
      `set "ORCA_CODA_PAYLOAD_FILE=%TEMP%\\orca-coda-hook-%RANDOM%%RANDOM%.json"`,
      `>"${payloadFile}" echo(!CODA_HOOK_PAYLOAD!`,
      // Input redirection avoids spawning cmd's extra pipeline shells on every event.
      `<"${payloadFile}" ${buildWindowsAgentHookPostCommand('coda', [
        '  --data-urlencode "hook_event_name=%CODA_HOOK_EVENT%" ^',
        '  --data-urlencode "session_id=%CODA_HOOK_SESSION_ID%" ^',
        '  --data-urlencode "cwd=%CODA_HOOK_CWD%" ^'
      ])}`,
      `del "${payloadFile}" 2>nul`,
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Refresh surviving PTYs; silence sourcing failures from endpoint races or CRLF damage.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    // Drain gated input before every exit path so coda cannot block mid-write.
    'if [ "$CODA_HOOK_EVENT" = PreToolUse ]; then',
    `  ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // Forward coda's JSON payload verbatim; rebuilding arbitrary text in shell is unsafe.
    'payload="$CODA_HOOK_PAYLOAD"',
    'orca_post_coda_event() {',
    ...buildPosixAgentHookPostCommand('coda').map((line) => `  ${line}`),
    '}',
    // Detach the observer POST: coda waits for gate stderr EOF before releasing the tool.
    'if [ "$CODA_HOOK_EVENT" = PreToolUse ]; then',
    '  orca_post_coda_event >/dev/null 2>&1 &',
    'else',
    '  orca_post_coda_event >/dev/null 2>&1 || :',
    'fi',
    'exit 0',
    ''
  ].join('\n')
}

export class CodaHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getCodaConfigPath()
    const scriptPath = getCodaManagedScriptPath()
    const table = readCodaHooksTable(configPath)
    if (table === null) {
      return {
        agent: 'coda',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse coda settings.json hooks object'
      }
    }
    const scriptPresent = existsSync(scriptPath)
    const managedCommand = getCodaManagedCommand(scriptPath)
    const isManaged = createManagedCommandMatcher(getCodaManagedScriptFileName())
    const missing: string[] = []
    const outdated: string[] = []
    const userOwned: string[] = []
    let managedCount = 0
    for (const event of CODA_HOOK_EVENTS) {
      const groups = table[event] ?? []
      const handlers = groups.flatMap((group) => group.hooks)
      const commands = handlers.map(handlerCommand)
      // A stale duplicate beside the current command still runs, so only a lone current entry counts.
      if (commands.includes(managedCommand) && commands.filter((c) => isManaged(c)).length === 1) {
        managedCount += 1
      } else if (commands.some((c) => isManaged(c))) {
        outdated.push(event)
      } else if (handlers.length > 0) {
        userOwned.push(event)
      } else {
        // Install appends Orca to user groups, so they count as missing rather than user-owned.
        missing.push(event)
      }
    }
    const hasManagedEntries = managedCount > 0 || outdated.length > 0
    const managedHooksPresent = hasManagedEntries || scriptPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (managedCount === CODA_HOOK_EVENTS.length && scriptPresent) {
      state = 'installed'
      detail = null
    } else if (!hasManagedEntries && missing.length === CODA_HOOK_EVENTS.length) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      const parts: string[] = []
      if (hasManagedEntries && !scriptPresent) {
        parts.push('Managed hook script missing')
      }
      if (outdated.length > 0) {
        parts.push(`Managed hook command outdated for events: ${outdated.join(', ')}`)
      }
      if (missing.length > 0) {
        parts.push(`Managed hook missing for events: ${missing.join(', ')}`)
      }
      if (userOwned.length > 0) {
        parts.push(`User-owned hooks kept for events: ${userOwned.join(', ')}`)
      }
      detail = parts.join('; ')
    }
    return { agent: 'coda', state, configPath, managedHooksPresent, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getCodaConfigPath()
    const scriptPath = getCodaManagedScriptPath()
    const table = readCodaHooksTable(configPath)
    if (table === null) {
      return {
        agent: 'coda',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse coda settings.json hooks'
      }
    }
    writeManagedScript(scriptPath, getManagedScript())
    // An absent file is a fresh install, not a parse failure; malformed content still errors.
    const content = readConfigContent(configPath) || '{}'
    const edited = applyCodaManagedHooks(content, CODA_HOOK_EVENTS, getCodaManagedCommand(scriptPath))
    writeConfigContent(configPath, edited.content)
    return this.getStatus()
  }

  // Coda invokes the configured file, so upgrades must refresh existing scripts.
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getCodaManagedScriptPath(), getManagedScript())
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    // Remote hook execution assumes POSIX; Windows remotes are unsupported.
    const remoteConfigPath = getCodaRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getCodaPosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    try {
      const body = await readTextFileRemote(sftp, remoteConfigPath)
      // An absent file is a fresh install, not a parse failure; malformed content still errors.
      const content = body ?? '{}'
      const parsed = parseCodaHooksTable(content)
      if (parsed === null) {
        return {
          agent: 'coda',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Could not parse remote coda settings.json hooks'
        }
      }
      // Publish the script before config so interrupted installs cannot reference a missing file.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      const edited = applyCodaManagedHooks(
        content,
        CODA_HOOK_EVENTS,
        getCodaRemoteManagedCommand(remoteScriptPath)
      )
      // computedFrom rejects the write when the user saved settings.json while we published.
      const published = await writeTextFileRemoteAtomic(sftp, remoteConfigPath, edited.content, {
        computedFrom: body
      })
      if (!published) {
        return {
          agent: 'coda',
          state: 'error',
          configPath: remoteConfigPath,
          managedHooksPresent: false,
          detail: 'Remote coda settings.json changed during install; retry'
        }
      }
      return {
        agent: 'coda',
        state: edited.userOwnedEvents.length > 0 ? 'partial' : 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail:
          edited.userOwnedEvents.length > 0
            ? `User-owned hooks kept for events: ${edited.userOwnedEvents.join(', ')}`
            : null
      }
    } catch (error) {
      return {
        agent: 'coda',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getCodaConfigPath()
    const content = readConfigContent(configPath)
    const removed = removeCodaManagedHooks(content)
    if (removed.changed) {
      writeConfigContent(configPath, removed.content)
    }
    return this.getStatus()
  }
}

export const codaHookService = new CodaHookService()

function readCodaHooksTable(configPath: string): CodaHooksTable | null {
  if (!existsSync(configPath)) {
    return {}
  }
  try {
    return parseCodaHooksTable(readFileSync(configPath, 'utf-8'))
  } catch {
    return null
  }
}

function readConfigContent(configPath: string): string {
  try {
    return existsSync(configPath) ? readFileSync(configPath, 'utf-8') : ''
  } catch {
    return ''
  }
}

function writeConfigContent(configPath: string, content: string): void {
  if (readConfigContent(configPath) === content) {
    return
  }
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, content, 'utf-8')
}
