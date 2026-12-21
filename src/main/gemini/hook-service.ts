import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  buildManagedCommandHook,
  MANAGED_HOOK_TIMEOUT_MILLISECONDS,
  type HookDefinition,
  type HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { readHooksJson } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  refreshOwnedHookEntriesInFile,
  replaceHookInvocation
} from '../agent-hooks/installation/configuration/refresh-owned-hook-entries'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import type { ManagedAgentHookScriptRefreshOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'

// Gemini has no permission-prompt hook, so approvals cannot produce an Orca waiting state.
// Gemini uses BeforeTool; remove stale Claude-style PreToolUse registrations below.
const GEMINI_EVENTS = ['BeforeAgent', 'AfterAgent', 'AfterTool', 'BeforeTool'] as const
const GEMINI_KNOWN_EVENTS: ReadonlySet<string> = new Set(GEMINI_EVENTS)

function getConfigPath(): string {
  return join(homedir(), '.gemini', 'settings.json')
}

function getManagedScriptFileName(): string {
  return process.platform === 'win32' ? 'gemini-hook.cmd' : 'gemini-hook.sh'
}

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(getManagedScriptFileName())
}

function getManagedCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsBatchHookCommand(scriptPath, { fallbackStdout: '{}' })
    : getPosixManagedCommand(scriptPath)
}

// The script answers {} before any guard, so the skipped-script path answers the same.
function getPosixManagedCommand(scriptPath: string): string {
  return wrapPosixHookCommand(scriptPath, {}, { fallbackStdout: '{}' })
}

export function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      // Delayed expansion corrupts literal ! characters in paths and hook coordinates.
      'setlocal DisableDelayedExpansion',
      // Reply before guards can exit so Gemini always receives valid hook JSON.
      'echo {}',
      // Refresh endpoint credentials for PTYs that outlive an Orca restart.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookPostCommand('gemini'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Reply before guards can exit so Gemini always receives valid hook JSON.
    'printf "{}\\n"',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('gemini'),
    // Refresh endpoint credentials for PTYs that outlive an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Form fields preserve arbitrary path text; stdin and curl -K keep payloads and tokens off argv.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/gemini',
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

/** Orca's Gemini hooks replace any it wrote earlier; the user's own hooks stay. */
function withManagedGeminiHooks(
  config: HooksConfig,
  command: string,
  scriptFileName: string
): HooksConfig['hooks'] {
  // Match filenames so moved scripts replace stale registrations rather than duplicating them.
  const isManagedCommand = createManagedCommandMatcher(scriptFileName)
  const nextHooks = { ...config.hooks }
  const managedEvents = new Set<string>(GEMINI_EVENTS)

  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (managedEvents.has(eventName)) {
      continue
    }
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  for (const eventName of GEMINI_EVENTS) {
    const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
    const cleaned = removeManagedCommands(current, isManagedCommand)
    const definition: HookDefinition = {
      // Gemini hook timeouts use milliseconds.
      hooks: [buildManagedCommandHook(command, MANAGED_HOOK_TIMEOUT_MILLISECONDS)]
    }
    nextHooks[eventName] = [...cleaned, definition]
  }
  return nextHooks
}

function remoteError(configPath: string, detail: string): AgentHookInstallStatus {
  return { agent: 'gemini', state: 'error', configPath, managedHooksPresent: false, detail }
}

export class GeminiHookService {
  async refreshManagedScripts(options?: ManagedAgentHookScriptRefreshOptions): Promise<void> {
    const scriptPath = getManagedScriptPath()
    const scriptExists = await refreshManagedScriptIfPresent(scriptPath, getManagedScript())
    if (!options?.refreshOwnedEntries || !scriptExists) {
      return
    }
    const command = getManagedCommand(scriptPath)
    const isManaged = createManagedCommandMatcher(getManagedScriptFileName(), {
      managedDir: dirname(scriptPath)
    })
    await refreshOwnedHookEntriesInFile({
      configPath: getConfigPath(),
      knownEvents: GEMINI_KNOWN_EVENTS,
      isManaged,
      replaceHook: (_eventName, existing) =>
        existing.command === command && existing.args === undefined && existing.shell === undefined
          ? null
          : replaceHookInvocation(existing, { command }),
      shouldContinue: options.shouldContinue
    })
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const config = readHooksJson(configPath)
    if (!config) {
      return {
        agent: 'gemini',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Gemini settings.json'
      }
    }

    const command = getManagedCommand(scriptPath)
    const missing: string[] = []
    let presentCount = 0
    for (const eventName of GEMINI_EVENTS) {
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
    const managedHooksPresent = presentCount > 0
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
    return { agent: 'gemini', state, configPath, managedHooksPresent, detail }
  }

  install(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getManagedScriptPath()
    const config = readHooksJson(configPath)
    if (!config) {
      return {
        agent: 'gemini',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Gemini settings.json'
      }
    }

    const command = getManagedCommand(scriptPath)
    config.hooks = withManagedGeminiHooks(config, command, getManagedScriptFileName())
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(configPath, config)
    return this.getStatus()
  }

  // Remote hooks use POSIX paths and the same event/config contract as local installation.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = `${remoteHome.replace(/\/$/, '')}/.gemini/settings.json`
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/gemini-hook.sh`
    try {
      const command = getPosixManagedCommand(remoteScriptPath)
      // Publish scripts before config so interrupted installs cannot reference missing files.
      // Remote hook syntax is POSIX regardless of the client platform.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      for (let attempt = 0; ; attempt++) {
        const snapshot = await readHooksJsonRemoteWithRaw(sftp, remoteConfigPath)
        if (!snapshot.config) {
          return remoteError(remoteConfigPath, 'Could not parse remote Gemini settings.json')
        }
        // A save after the read is kept; re-read and redo the merge on the user's revision.
        const next = {
          ...snapshot.config,
          hooks: withManagedGeminiHooks(snapshot.config, command, 'gemini-hook.sh')
        }
        if (
          await writeHooksJsonRemote(sftp, remoteConfigPath, next, { computedFrom: snapshot.raw })
        ) {
          return {
            agent: 'gemini',
            state: 'installed',
            configPath: remoteConfigPath,
            managedHooksPresent: true,
            detail: null
          }
        }
        if (attempt === 2) {
          return remoteError(
            remoteConfigPath,
            `${remoteConfigPath} kept changing while Orca updated it`
          )
        }
      }
    } catch (err) {
      return {
        agent: 'gemini',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: err instanceof Error ? err.message : String(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const config = readHooksJson(configPath)
    if (!config) {
      return {
        agent: 'gemini',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not parse Gemini settings.json'
      }
    }

    const nextHooks = { ...config.hooks }
    const isManagedCommand = createManagedCommandMatcher(getManagedScriptFileName())
    for (const [eventName, definitions] of Object.entries(nextHooks)) {
      if (!Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand)
      if (cleaned.length === 0) {
        delete nextHooks[eventName]
      } else {
        nextHooks[eventName] = cleaned
      }
    }
    config.hooks = nextHooks
    writeHooksJson(configPath, config)
    return this.getStatus()
  }
}

export const geminiHookService = new GeminiHookService()
