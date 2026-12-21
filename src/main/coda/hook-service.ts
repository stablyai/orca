import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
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
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  buildWindowsHookEnvironmentGuardLines,
  WINDOWS_HOOK_STDIN_READER
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  applyCodaManagedHooks,
  handlerCommand,
  parseCodaHooksTable,
  removeCodaManagedHooks,
  type CodaHooksTable
} from './hook-config'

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
    // Coda delivers the JSON payload on stdin (no CODA_HOOK_* env vars exist); spool stdin to a
    // temp file and post it as `payload` so the server can read session_id from the JSON.
    const payloadFile = '%ORCA_CODA_PAYLOAD_FILE%'
    return [
      '@echo off',
      // Delayed expansion keeps JSON quotes and & out of cmd parsing.
      'setlocal EnableDelayedExpansion',
      // Refresh endpoint credentials for PTYs surviving an Orca restart.
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%ORCA_AGENT_HOOK_ENDPOINT%" 2>nul',
      // Guard before reading: abandoned Windows stdin can hang forever outside Orca (#11549).
      ...buildWindowsHookEnvironmentGuardLines(),
      // Spool coda's stdin JSON once; the curl stdin redirection posts it as `payload`.
      `set "ORCA_CODA_PAYLOAD_FILE=%TEMP%\\orca-coda-hook-%RANDOM%%RANDOM%.json"`,
      `${WINDOWS_HOOK_STDIN_READER} >"${payloadFile}" 2>nul`,
      // Input redirection avoids spawning cmd's extra pipeline shells on every event. The
      // stdinFile form prefixes the curl invoke line itself (the block's first command); a
      // block-level prefix would bind to the leading `set` instead and post an empty payload.
      buildWindowsAgentHookPostCommand({ delayedExpansion: 'coda', stdinFile: payloadFile }),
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
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    // Drain gated input before every exit path so coda cannot block mid-write.
    '  case "$-" in *i*) : ;; esac',
    `  ${POSIX_HOOK_STDIN_DRAIN_COMMAND}`,
    '  exit 0',
    'fi',
    // Coda delivers the JSON payload on stdin (no CODA_HOOK_* env vars exist); capture it once.
    'payload="$(cat)"',
    'orca_post_coda_event() {',
    ...buildPosixAgentHookPostCommand('coda').map((line) => `  ${line}`),
    '}',
    // Detach the observer POST: coda waits for gate stderr EOF before releasing the tool.
    'case "$payload" in *\'"PreToolUse"\'*) orca_post_coda_event >/dev/null 2>&1 & ;; *) orca_post_coda_event >/dev/null 2>&1 || : ;; esac',
    'exit 0',
    ''
  ].join('\n')
}

export class CodaHookService {
  async getStatus(): Promise<AgentHookInstallStatus> {
    const configPath = getCodaConfigPath()
    const scriptPath = getCodaManagedScriptPath()
    const table = await readCodaHooksTable(configPath)
    if (table === null) {
      return {
        agent: 'coda',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse coda settings.json hooks object'
      }
    }
    const scriptPresent = await fileExists(scriptPath)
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

  async install(options?: { shouldContinue?: () => boolean }): Promise<AgentHookInstallStatus> {
    const configPath = getCodaConfigPath()
    const scriptPath = getCodaManagedScriptPath()
    const table = await readCodaHooksTable(configPath)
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
    // A disable that removed the hooks during the awaits must not be undone by this write.
    if (options?.shouldContinue && !options.shouldContinue()) {
      return this.getStatus()
    }
    // An absent file is a fresh install, not a parse failure; malformed content still errors.
    const sourceContent = await readConfigContent(configPath)
    const edited = applyCodaManagedHooks(
      sourceContent || '{}',
      CODA_HOOK_EVENTS,
      getCodaManagedCommand(scriptPath)
    )
    if (options?.shouldContinue && !options.shouldContinue()) {
      return this.getStatus()
    }
    await writeConfigContent(configPath, sourceContent, edited.content)
    // A disable that lands after the write must win: undo the publish instead of leaving
    // hooks installed with no later pass to remove them.
    if (options?.shouldContinue && !options.shouldContinue()) {
      await this.remove()
    }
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
      // A skipped malformed event is user data we did not install into, so the install is incomplete.
      // Preserved user-owned handlers are informational: every managed hook was installed.
      const detailParts = [
        edited.userOwnedEvents.length > 0 &&
          `User-owned hooks kept for events: ${edited.userOwnedEvents.join(', ')}`,
        edited.skippedMalformedEvents.length > 0 &&
          `Malformed events skipped: ${edited.skippedMalformedEvents.join(', ')}`
      ].filter(Boolean)
      return {
        agent: 'coda',
        state: edited.skippedMalformedEvents.length > 0 ? 'partial' : 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: detailParts.length > 0 ? detailParts.join('; ') : null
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

  async remove(): Promise<AgentHookInstallStatus> {
    const configPath = getCodaConfigPath()
    const content = await readConfigContent(configPath)
    const removed = removeCodaManagedHooks(content)
    if (removed.changed) {
      await writeConfigContent(configPath, content, removed.content)
    }
    return this.getStatus()
  }
}

export const codaHookService = new CodaHookService()

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function readCodaHooksTable(configPath: string): Promise<CodaHooksTable | null> {
  if (!(await fileExists(configPath))) {
    return {}
  }
  try {
    return parseCodaHooksTable(await readFile(configPath, 'utf-8'))
  } catch {
    return null
  }
}

async function readConfigContent(configPath: string): Promise<string> {
  try {
    return (await fileExists(configPath)) ? await readFile(configPath, 'utf-8') : ''
  } catch {
    return ''
  }
}

async function writeConfigContent(
  configPath: string,
  sourceContent: string,
  content: string
): Promise<void> {
  const current = await readConfigContent(configPath)
  if (current === content) {
    return
  }
  if (current !== sourceContent) {
    throw new Error('coda settings.json changed during hook edit; retry to reapply')
  }
  await mkdir(dirname(configPath), { recursive: true })
  // Atomic publish: writeFile truncates in place, so a failed write would leave the user's
  // settings.json damaged; temp+rename replaces the file in one step. The existing mode is
  // preserved so a 0600 file does not widen to 0644 under umask 022 on POSIX.
  let mode: number | undefined
  if (process.platform !== 'win32') {
    try {
      mode = (await stat(configPath)).mode & 0o777
    } catch {
      mode = undefined
    }
  }
  const tempPath = `${configPath}.orca-tmp-${process.pid}-${Date.now()}`
  await writeFile(tempPath, content, { encoding: 'utf-8', mode, flag: 'wx' })
  if (mode !== undefined) {
    await chmod(tempPath, mode)
  }
  try {
    await rename(tempPath, configPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}
