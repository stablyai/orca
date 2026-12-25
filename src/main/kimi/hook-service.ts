import { rethrowFileWriteError } from '../filesystem/file-write-error'
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, posix as pathPosix } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { errorMessage } from '../../shared/errors/error-message'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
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
  applyManagedKimiHooks,
  KIMI_HOOK_EVENTS,
  inspectManagedKimiHooks,
  removeManagedKimiHooks
} from './kimi-hook-config-toml'

// Honor the same KIMI_CODE_HOME as the CLI and session scanner.
function getKimiHome(): string {
  return process.env.KIMI_CODE_HOME?.trim() || join(homedir(), '.kimi-code')
}

function getConfigPath(): string {
  return join(getKimiHome(), 'config.toml')
}

const UNMERGEABLE_CONFIG_DETAIL =
  "Could not add Orca's [[hooks]] without making Kimi config.toml invalid. Remove the inline `hooks = [...]` line from config.toml or convert it to [[hooks]] tables, then restart Orca."

// Kimi uses cmd.exe on Windows and sh elsewhere; Git Bash is only for its Shell tool.
const POSIX_SCRIPT_FILE_NAME = 'kimi-hook.sh'
const WINDOWS_SCRIPT_FILE_NAME = 'kimi-hook.cmd'

// Share ownership across status/install/remove/orphan recovery, including legacy .sh entries on Windows.
const isManagedKimiCommand = createManagedCommandMatcher(POSIX_SCRIPT_FILE_NAME)

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(
    process.platform === 'win32' ? WINDOWS_SCRIPT_FILE_NAME : POSIX_SCRIPT_FILE_NAME
  )
}

export function getManagedCommand(scriptPath: string): string {
  return process.platform === 'win32'
    ? wrapWindowsBatchHookCommand(scriptPath)
    : wrapPosixHookCommand(scriptPath)
}

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      // Refresh endpoint credentials for PTYs surviving an Orca restart.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookCoordinateGuardLines(),
      buildWindowsAgentHookCurlPostCommand('kimi'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }
  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('kimi'),
    // Refresh endpoint credentials for PTYs surviving an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Form fields preserve arbitrary path text; stdin and curl -K keep payloads and tokens off argv.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/kimi',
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

/** Empty means missing; null means unreadable and must surface an error. */
function readConfigToml(configPath: string): string | null {
  if (!existsSync(configPath)) {
    return ''
  }
  try {
    return readFileSync(configPath, 'utf-8')
  } catch {
    return null
  }
}

// An open value can hide an older block or swallow a new one until the file is repaired.
function checkedKimiConfig(
  configPath: string,
  text: string | null,
  location: 'local' | 'remote'
): { text: string; events: Set<string> } | AgentHookInstallStatus {
  const hooks = text === null ? null : inspectManagedKimiHooks(text, isManagedKimiCommand)
  if (text !== null && hooks?.complete && !hooks.unsafe) {
    return { text, events: hooks.events }
  }
  return {
    agent: 'kimi',
    state: 'error',
    configPath,
    managedHooksPresent: hooks?.present ?? false,
    ...(location === 'local' && !hooks?.unsafe ? { failureKind: hooks ? 'parse' : 'read' } : {}),
    detail:
      text === null
        ? 'Could not read Kimi config.toml'
        : hooks?.unsafe
          ? 'Could not safely update a hand-edited Orca hook. Check its [[hooks]] table in config.toml.'
          : 'Could not verify Kimi hooks. Close the unfinished string or array in config.toml and try again.'
  }
}

// Atomic replacement protects interrupted writes; a rolling backup permits recovery.
function writeConfigToml(configPath: string, text: string): void {
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  // Atomic rename gives the config the temp file's mode.
  let mode = 0o600
  if (existsSync(configPath)) {
    try {
      if (readFileSync(configPath, 'utf-8') === text) {
        return
      }
    } catch {}
    try {
      mode = statSync(configPath).mode & 0o777
    } catch (error) {
      // Concurrent deletion leaves no mode to preserve; other errors must propagate.
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmpPath, text, { encoding: 'utf-8', mode: 0o600 })
    chmodSync(tmpPath, mode)
    if (existsSync(configPath)) {
      copyFileSync(configPath, `${configPath}.bak`)
    }
    renameSync(tmpPath, configPath)
  } catch (error) {
    rethrowFileWriteError(error, configPath)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}

function buildStatus(present: Set<string>, configPath: string): AgentHookInstallStatus {
  const missing = KIMI_HOOK_EVENTS.filter((event) => !present.has(event))
  let state: AgentHookInstallState
  let detail: string | null
  if (missing.length === 0) {
    state = 'installed'
    detail = null
  } else if (present.size === 0) {
    state = 'not_installed'
    detail = null
  } else {
    state = 'partial'
    detail = `Managed hook missing for events: ${missing.join(', ')}`
  }
  return { agent: 'kimi', state, configPath, managedHooksPresent: present.size > 0, detail }
}

export class KimiHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const config = checkedKimiConfig(configPath, readConfigToml(configPath), 'local')
    if (!('text' in config)) {
      return config
    }
    return buildStatus(config.events, configPath)
  }

  install(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const config = checkedKimiConfig(configPath, readConfigToml(configPath), 'local')
    if (!('text' in config)) {
      return config
    }
    const scriptPath = getManagedScriptPath()
    const next = applyManagedKimiHooks(
      config.text,
      getManagedCommand(scriptPath),
      isManagedKimiCommand
    )
    if (next?.installed) {
      // Write the script first so config.toml never points at a missing script.
      writeManagedScript(scriptPath, getManagedScript())
    }
    // A refused merge still writes the repaired text that drops a stale duplicate block.
    if (next) {
      writeConfigToml(configPath, next.text)
    }
    if (!next?.installed) {
      console.warn(
        `[agent-hooks] Kimi managed hook install failed for ${configPath}: ${UNMERGEABLE_CONFIG_DETAIL}`
      )
      return {
        agent: 'kimi',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: UNMERGEABLE_CONFIG_DETAIL
      }
    }
    return this.getStatus()
  }

  // Remote hooks assume POSIX sh.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = pathPosix.join(remoteHome, '.kimi-code', 'config.toml')
    const remoteScriptPath = pathPosix.join(
      remoteHome,
      '.orca',
      'agent-hooks',
      POSIX_SCRIPT_FILE_NAME
    )
    try {
      // Kimi creates config lazily; a missing remote file starts empty.
      const config = checkedKimiConfig(
        remoteConfigPath,
        (await readTextFileRemote(sftp, remoteConfigPath)) ?? '',
        'remote'
      )
      if (!('text' in config)) {
        return config
      }
      const next = applyManagedKimiHooks(
        config.text,
        wrapPosixHookCommand(remoteScriptPath),
        isManagedKimiCommand
      )
      if (!next?.installed) {
        if (next) {
          await writeTextFileRemoteAtomic(sftp, remoteConfigPath, next.text)
        }
        throw new Error(UNMERGEABLE_CONFIG_DETAIL)
      }
      // Write the script first so config.toml never points at a missing script.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      await writeTextFileRemoteAtomic(sftp, remoteConfigPath, next.text)
      return {
        agent: 'kimi',
        state: 'installed',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (err) {
      return {
        agent: 'kimi',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: errorMessage(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const config = checkedKimiConfig(configPath, readConfigToml(configPath), 'local')
    if (!('text' in config)) {
      return config
    }
    const { text: nextText, changed } = removeManagedKimiHooks(config.text, isManagedKimiCommand)
    if (changed) {
      writeConfigToml(configPath, nextText)
    }
    return this.getStatus()
  }
}

export const kimiHookService = new KimiHookService()
