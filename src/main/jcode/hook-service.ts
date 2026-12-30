import { existsSync, readFileSync } from 'node:fs'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '../../shared/errors/error-message'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { editTextFileRemote } from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  buildPosixPaneEarlyExitCommand,
  buildWindowsCmdPaneEarlyExitLine,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_HOOK_STDIN_DRAIN_COMMAND
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  applyJcodeManagedHooks,
  parseJcodeHooksTable,
  removeJcodeManagedHooks,
  type JcodeHooksResult
} from './hook-config'
import {
  getJcodeConfigPath,
  getJcodeManagedCommand,
  getJcodeManagedScriptFileName,
  getJcodeManagedScriptPath,
  getJcodePosixManagedScriptFileName,
  getJcodeRemoteConfigPath,
  getJcodeRemoteManagedCommand,
  JCODE_HOOK_EVENTS
} from './hook-settings'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    // With the helper there is no temp file or more.com; the fallback posts JCODE_HOOK_PAYLOAD through a temp file.
    const payloadFile = '!ORCA_JCODE_PAYLOAD_FILE!'
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      // Exit before endpoint load, pre_tool drain, or temp payload creation outside Orca (#11549).
      buildWindowsCmdPaneEarlyExitLine(),
      buildWindowsAgentHookPostCommand('jcode', {
        extraFields: [
          ['payload', 'JCODE_HOOK_PAYLOAD'],
          ['hook_event_name', 'JCODE_HOOK_EVENT'],
          ['session_id', 'JCODE_HOOK_SESSION_ID'],
          ['cwd', 'JCODE_HOOK_CWD', { delayed: true }]
        ],
        delayedExpansion: true,
        stdinFile: payloadFile,
        fallbackBeforeCurl: [
          // Drain pre_tool input before POST so jcode cannot block writing a payload larger than the pipe.
          `if "%JCODE_HOOK_EVENT%"=="pre_tool" ${WINDOWS_HOOK_STDIN_DRAIN_COMMAND}`,
          `set "ORCA_JCODE_PAYLOAD_FILE=%TEMP%\\orca-jcode-hook-%RANDOM%%RANDOM%.json"`,
          // Delayed expansion keeps JSON quotes and & out of cmd parsing.
          'setlocal EnableDelayedExpansion',
          `>"${payloadFile}" echo(!JCODE_HOOK_PAYLOAD!`
        ],
        fallbackAfterCurl: [`del "${payloadFile}" 2>nul`]
      }),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    buildPosixPaneEarlyExitCommand(),
    // Refresh surviving PTYs; silence sourcing failures from endpoint races or CRLF damage.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    // Drain gated input before every exit path so jcode cannot block mid-write.
    'if [ "$JCODE_HOOK_EVENT" = pre_tool ]; then',
    `  ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // Forward jcode's JSON payload verbatim; rebuilding arbitrary text in shell is unsafe.
    'payload="$JCODE_HOOK_PAYLOAD"',
    'orca_post_jcode_event() {',
    ...buildPosixAgentHookPostCommand('jcode').map((line) => `  ${line}`),
    '}',
    // Detach the observer POST: jcode waits for gate stderr EOF before releasing the tool.
    'if [ "$JCODE_HOOK_EVENT" = pre_tool ]; then',
    '  orca_post_jcode_event >/dev/null 2>&1 &',
    'else',
    '  orca_post_jcode_event >/dev/null 2>&1 || :',
    'fi',
    'exit 0',
    ''
  ].join('\n')
}

export class JcodeHookService {
  getStatus(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const scriptPath = getJcodeManagedScriptPath()
    const table = readJcodeHooksTable(configPath)
    if (typeof table === 'string') {
      return {
        agent: 'jcode',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        failureKind: table,
        detail: 'Could not parse jcode config.toml [hooks] table'
      }
    }
    const scriptPresent = existsSync(scriptPath)
    const managedCommand = getJcodeManagedCommand(scriptPath)
    const isManaged = createManagedCommandMatcher(getJcodeManagedScriptFileName())
    const missing: string[] = []
    const outdated: string[] = []
    const userOwned: string[] = []
    let managedCount = 0
    for (const event of JCODE_HOOK_EVENTS) {
      const value = table[event]
      const commands = typeof value === 'string' ? [value] : (value ?? [])
      // A stale duplicate beside the current command still runs, so only a lone current entry counts.
      if (commands.includes(managedCommand) && commands.filter(isManaged).length === 1) {
        managedCount += 1
      } else if (commands.some(isManaged)) {
        outdated.push(event)
      } else if (typeof value === 'string') {
        userOwned.push(event)
      } else {
        // Install appends Orca to user arrays, so they count as missing rather than user-owned.
        missing.push(event)
      }
    }
    const hasManagedEntries = managedCount > 0 || outdated.length > 0
    const managedHooksPresent = hasManagedEntries || scriptPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (managedCount === JCODE_HOOK_EVENTS.length && scriptPresent) {
      state = 'installed'
      detail = null
    } else if (!hasManagedEntries && missing.length === JCODE_HOOK_EVENTS.length) {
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
    return { agent: 'jcode', state, configPath, managedHooksPresent, hasManagedEntries, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const scriptPath = getJcodeManagedScriptPath()
    const table = readJcodeHooksTable(configPath)
    if (typeof table === 'string') {
      return {
        agent: 'jcode',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        failureKind: table,
        detail: 'Could not parse jcode config.toml [hooks] table'
      }
    }
    writeManagedScript(scriptPath, getManagedScript())
    const content = readConfigContent(configPath)
    const edited = applyJcodeManagedHooks(
      content,
      JCODE_HOOK_EVENTS,
      getJcodeManagedCommand(scriptPath),
      getJcodeManagedScriptFileName()
    )
    writeConfigContent(configPath, edited.content)
    return this.getStatus()
  }

  // jcode invokes the configured file, so upgrades must refresh existing scripts.
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getJcodeManagedScriptPath(), getManagedScript())
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    // Remote hook execution assumes POSIX; Windows remotes are unsupported.
    const remoteConfigPath = getJcodeRemoteConfigPath(remoteHome)
    const remoteScriptFileName = getJcodePosixManagedScriptFileName()
    const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    try {
      return await editTextFileRemote<AgentHookInstallStatus>(
        sftp,
        remoteConfigPath,
        async (body) => {
          const content = body ?? ''
          const parsed = parseJcodeHooksTable(content)
          if (typeof parsed === 'string') {
            return {
              text: null,
              result: {
                agent: 'jcode',
                state: 'error',
                configPath: remoteConfigPath,
                managedHooksPresent: false,
                detail: 'Could not parse remote jcode config.toml [hooks] table'
              }
            }
          }
          // Publish the script before config so interrupted installs cannot reference a missing file.
          await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
          const edited = applyJcodeManagedHooks(
            content,
            JCODE_HOOK_EVENTS,
            getJcodeRemoteManagedCommand(remoteScriptPath),
            remoteScriptFileName
          )
          return {
            text: edited.content,
            result: {
              agent: 'jcode',
              state: edited.userOwnedEvents.length > 0 ? 'partial' : 'installed',
              configPath: remoteConfigPath,
              managedHooksPresent: true,
              detail:
                edited.userOwnedEvents.length > 0
                  ? `User-owned hooks kept for events: ${edited.userOwnedEvents.join(', ')}`
                  : null
            }
          }
        }
      )
    } catch (error) {
      return {
        agent: 'jcode',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: errorMessage(error)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getJcodeConfigPath()
    const content = readConfigContent(configPath)
    const removed = removeJcodeManagedHooks(content, getJcodeManagedScriptFileName())
    if (removed.changed) {
      writeConfigContent(configPath, removed.content)
    }
    return this.getStatus()
  }
}

export const jcodeHookService = new JcodeHookService()

function readJcodeHooksTable(configPath: string): JcodeHooksResult {
  if (!existsSync(configPath)) {
    return {}
  }
  try {
    return parseJcodeHooksTable(readFileSync(configPath, 'utf-8'))
  } catch {
    return 'read'
  }
}

function readConfigContent(configPath: string): string {
  try {
    return existsSync(configPath) ? readFileSync(configPath, 'utf-8') : ''
  } catch {
    return ''
  }
}

// Temp file + rename: a failed write (disk full, crash) must not truncate the user's config.toml.
function writeConfigContent(configPath: string, content: string): void {
  writeHooksJson(configPath, {}, { serialized: content })
}
