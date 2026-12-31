import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix as pathPosix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { hasErrorCode } from '../../../../shared/errors/errno-code'
import { createManagedCommandMatcher } from '../commands/managed-hook-command-matching'
import { wrapPosixHookCommand } from '../commands/posix-hook-command'
import { writeHooksJsonAsync } from '../configuration/hooks-json-write-async'
import { readTextFileRemote, writeTextFileRemoteAtomic } from '../remote/hook-text-files-remote'
import { getSharedManagedScriptPath } from '../scripts/managed-hook-script-path'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript
} from '../scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../scripts/managed-script-write-remote'
import { buildPosixFormHookPostCommand } from '../scripts/hook-post-command'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines
} from '../scripts/hook-stdin-contract'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'
import {
  applyManagedVibeHooks,
  inspectManagedVibeHooks,
  removeManagedVibeHooks,
  VIBE_MANAGED_HOOKS
} from './vibe-hook-config-toml'

const AGENT = 'mistral-vibe'
const SCRIPT_FILE_NAME = 'mistral-vibe-hook.sh'

// Honor the same VIBE_HOME as the CLI, which expands a leading `~`.
function getVibeHome(): string {
  const configured = process.env.VIBE_HOME?.trim()
  return configured ? expandLeadingHomePath(configured, homedir()) : join(homedir(), '.vibe')
}

function getHooksPath(): string {
  return join(getVibeHome(), 'hooks.toml')
}

const UNMERGEABLE_DETAIL =
  "Could not add Orca's [[hooks]] without making Vibe's hooks.toml invalid. Convert an inline `hooks = [...]` line to [[hooks]] tables, then restart Orca."

// Vibe runs a hook through Git Bash or PowerShell on Windows, by the session's shell setting, and
// no one command line runs in both; its terminal still reports state there (OSC 7501).
const WINDOWS_DETAIL =
  "Vibe runs hooks through Git Bash or PowerShell on Windows, so Orca reads Vibe's status from its terminal reports instead."

const isManagedVibeCommand = createManagedCommandMatcher(SCRIPT_FILE_NAME)

function getManagedScriptPath(): string {
  return getSharedManagedScriptPath(SCRIPT_FILE_NAME)
}

/**
 * Vibe pipes each event's JSON to the command's stdin, wants stdout empty or JSON, and kills the
 * hook's process group when it exits, so the post runs in the foreground with its output dropped.
 */
export function getManagedVibeHookScript(): string {
  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines(AGENT),
    // The shared spool skips Claude-named tool events only; Vibe's are too frequent to keep too.
    'spool_vibe_event() {',
    '  case "$payload" in *\'"hook_event_name": "pre_tool"\'*|*\'"hook_event_name": "post_tool"\'*) return 0 ;; esac',
    '  spool_hook_event',
    '}',
    // Refresh endpoint credentials for PTYs surviving an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_vibe_event',
    '  exit 0',
    'fi',
    // Form fields preserve arbitrary path text; stdin and curl -K keep payloads and tokens off argv.
    ...buildPosixFormHookPostCommand({
      pathname: `/hook/${AGENT}`,
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${ORCA_PANE_KEY}',
        'tabId=${ORCA_TAB_ID}',
        'worktreeId=${ORCA_WORKTREE_ID}',
        'env=${ORCA_AGENT_HOOK_ENV}',
        'version=${ORCA_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || spool_vibe_event'
    }),
    'exit 0',
    ''
  ].join('\n')
}

/** Empty means missing; null means unreadable and must surface an error. */
async function readHooksToml(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8')
  } catch (error) {
    return hasErrorCode(error, 'ENOENT') ? '' : null
  }
}

// An open value can hide an older entry or swallow a new one until the file is repaired.
function checkedHooks(
  path: string,
  text: string | null,
  location: 'local' | 'remote'
): { text: string; names: Set<string> } | AgentHookInstallStatus {
  const hooks = text === null ? null : inspectManagedVibeHooks(text, isManagedVibeCommand)
  if (text !== null && hooks?.complete && !hooks.unsafe) {
    return { text, names: hooks.names }
  }
  return {
    agent: AGENT,
    state: 'error',
    configPath: path,
    managedHooksPresent: hooks?.present ?? false,
    ...(location === 'local' && !hooks?.unsafe ? { failureKind: hooks ? 'parse' : 'read' } : {}),
    detail:
      text === null
        ? "Could not read Vibe's hooks.toml"
        : hooks?.unsafe
          ? "Could not safely update a hand-edited Orca hook. Check its [[hooks]] table in Vibe's hooks.toml."
          : 'Could not verify Vibe hooks. Close the unfinished string or array in hooks.toml and try again.'
  }
}

function buildStatus(present: Set<string>, path: string): AgentHookInstallStatus {
  const missing = VIBE_MANAGED_HOOKS.filter((hook) => !present.has(hook.name))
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
    detail = `Managed hook missing for events: ${missing.map((hook) => hook.type).join(', ')}`
  }
  return { agent: AGENT, state, configPath: path, managedHooksPresent: present.size > 0, detail }
}

function windowsStatus(): AgentHookInstallStatus {
  return {
    agent: AGENT,
    state: 'skipped',
    configPath: '',
    managedHooksPresent: false,
    detail: WINDOWS_DETAIL
  }
}

// Written only over the text it was computed from; Vibe's own hooks editor writes this file too.
async function writeHooksToml(path: string, text: string, from: string): Promise<void> {
  await writeHooksJsonAsync(path, {}, { serialized: text, expectedRaw: from === '' ? null : from })
}

export class VibeHookService {
  async refreshManagedScripts(): Promise<void> {
    if (process.platform !== 'win32') {
      await refreshManagedScriptIfPresent(getManagedScriptPath(), getManagedVibeHookScript())
    }
  }

  async getStatus(): Promise<AgentHookInstallStatus> {
    if (process.platform === 'win32') {
      return windowsStatus()
    }
    const path = getHooksPath()
    const hooks = checkedHooks(path, await readHooksToml(path), 'local')
    return 'text' in hooks ? buildStatus(hooks.names, path) : hooks
  }

  async install(): Promise<AgentHookInstallStatus> {
    if (process.platform === 'win32') {
      return windowsStatus()
    }
    const path = getHooksPath()
    const hooks = checkedHooks(path, await readHooksToml(path), 'local')
    if (!('text' in hooks)) {
      return hooks
    }
    const scriptPath = getManagedScriptPath()
    const next = applyManagedVibeHooks(
      hooks.text,
      wrapPosixHookCommand(scriptPath),
      isManagedVibeCommand
    )
    if (next?.installed) {
      // Write the script first so hooks.toml never points at a missing script.
      await restoreManagedScript(scriptPath, getManagedVibeHookScript())
    }
    // A refused merge still writes the text that drops Orca's stale entries.
    if (next) {
      await writeHooksToml(path, next.text, hooks.text)
    }
    if (!next?.installed) {
      console.warn(
        `[agent-hooks] Vibe managed hook install failed for ${path}: ${UNMERGEABLE_DETAIL}`
      )
      return {
        agent: AGENT,
        state: 'error',
        configPath: path,
        managedHooksPresent: false,
        detail: UNMERGEABLE_DETAIL
      }
    }
    return this.getStatus()
  }

  // Remote hooks assume POSIX sh.
  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteHooksPath = pathPosix.join(remoteHome, '.vibe', 'hooks.toml')
    const remoteScriptPath = pathPosix.join(remoteHome, '.orca', 'agent-hooks', SCRIPT_FILE_NAME)
    try {
      // Vibe reads hooks.toml only when present; a missing remote file starts empty.
      const hooks = checkedHooks(
        remoteHooksPath,
        (await readTextFileRemote(sftp, remoteHooksPath)) ?? '',
        'remote'
      )
      if (!('text' in hooks)) {
        return hooks
      }
      const next = applyManagedVibeHooks(
        hooks.text,
        wrapPosixHookCommand(remoteScriptPath),
        isManagedVibeCommand
      )
      if (!next?.installed) {
        if (next) {
          await writeTextFileRemoteAtomic(sftp, remoteHooksPath, next.text)
        }
        throw new Error(UNMERGEABLE_DETAIL)
      }
      // Write the script first so hooks.toml never points at a missing script.
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedVibeHookScript())
      await writeTextFileRemoteAtomic(sftp, remoteHooksPath, next.text)
      return {
        agent: AGENT,
        state: 'installed',
        configPath: remoteHooksPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (err) {
      return {
        agent: AGENT,
        state: 'error',
        configPath: remoteHooksPath,
        managedHooksPresent: false,
        detail: errorMessage(err)
      }
    }
  }

  async remove(): Promise<AgentHookInstallStatus> {
    if (process.platform === 'win32') {
      return windowsStatus()
    }
    const path = getHooksPath()
    const hooks = checkedHooks(path, await readHooksToml(path), 'local')
    if (!('text' in hooks)) {
      return hooks
    }
    const { text, changed } = removeManagedVibeHooks(hooks.text, isManagedVibeCommand)
    if (changed) {
      await writeHooksToml(path, text, hooks.text)
    }
    return this.getStatus()
  }
}

export const vibeHookService = new VibeHookService()
