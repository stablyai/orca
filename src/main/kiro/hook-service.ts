import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix as pathPosix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { hooksJsonErrorStatus } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  listRemoteDirectory,
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  applyManagedKiroHooks,
  getKiroAgentsDir,
  getKiroManagedCommand,
  getKiroManagedCommandMatcher,
  getKiroManagedScriptPath,
  getKiroRemoteAgentsDir,
  getKiroRemoteManagedCommand,
  getKiroRemoteStandaloneManagedCommand,
  getKiroStandaloneManagedCommand,
  isKiroAgentConfigFileName,
  isKiroHooksConfigSupported,
  KIRO_HOOK_EVENTS,
  readManagedKiroHookEvents,
  removeManagedKiroHooks,
  serializeKiroAgentConfig
} from './hook-settings'
import { getKiroRemoteStandaloneHooksFilePath } from './standalone-hook-settings'
import {
  appendKiroStatusDetail,
  getKiroStandaloneHooksStatus,
  installKiroStandaloneHooks,
  installKiroStandaloneHooksRemote,
  removeKiroStandaloneHooks,
  withKiroStandaloneHooksStatus
} from './standalone-hooks'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { errorMessage } from '../../shared/errors/error-message'

// Kiro injects hook stdout into model context; every path must stay silent.
function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookCurlPostCommand('kiro'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('kiro'),
    // Refresh endpoint credentials for PTYs surviving an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...buildPosixAgentHookPostCommand('kiro').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

function noAgentsDetail(agentsDir: string): string {
  return `No custom Kiro agents in ${agentsDir}. On Kiro's V2 engine the built-in default agent cannot carry hooks; create one with \`kiro-cli agent create\` and make it the default so Orca can track Kiro's status`
}

type AgentFileRead =
  | { fileName: string; config: Record<string, unknown> }
  | { fileName: string; error: string; unparsable?: boolean }

function status(
  configPath: string,
  state: AgentHookInstallState,
  detail: string | null,
  managedHooksPresent = false
): AgentHookInstallStatus {
  return { agent: 'kiro', state, configPath, managedHooksPresent, detail }
}

function parseAgentConfig(fileName: string, text: string): AgentFileRead {
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(text)
    if (!isPlainRecord(parsed)) {
      return { fileName, error: 'not a JSON object' }
    }
    if (!isKiroHooksConfigSupported(parsed)) {
      return { fileName, error: 'unsupported hooks structure' }
    }
    return { fileName, config: parsed }
  } catch {
    return { fileName, error: 'not valid JSON', unparsable: true }
  }
}

/** null when the directory itself cannot be read; [] when it does not exist. */
function readLocalAgentFiles(agentsDir: string): AgentFileRead[] | null {
  let fileNames: string[]
  try {
    fileNames = readdirSync(agentsDir).filter(isKiroAgentConfigFileName).sort()
  } catch (error) {
    return isDefinitiveAbsence(error) ? [] : null
  }
  return fileNames.map((fileName) => {
    try {
      return parseAgentConfig(fileName, readFileSync(join(agentsDir, fileName), 'utf-8'))
    } catch {
      return { fileName, error: 'could not be read' }
    }
  })
}

function buildStatus(agentsDir: string, files: AgentFileRead[]): AgentHookInstallStatus {
  if (files.length === 0) {
    return status(agentsDir, 'not_installed', noAgentsDetail(agentsDir))
  }
  const isManaged = getKiroManagedCommandMatcher()
  const problems: string[] = []
  let managedHooksPresent = false
  let complete = 0
  for (const file of files) {
    if ('error' in file) {
      problems.push(`${file.fileName} is ${file.error}`)
      continue
    }
    const present = readManagedKiroHookEvents(file.config, isManaged)
    managedHooksPresent ||= present.size > 0
    const missing = KIRO_HOOK_EVENTS.filter((event) => !present.has(event))
    if (missing.length === 0) {
      complete += 1
    } else if (present.size > 0) {
      problems.push(`${file.fileName} is missing managed hooks for: ${missing.join(', ')}`)
    } else {
      problems.push(`${file.fileName} has no Orca hooks`)
    }
  }
  if (problems.length === 0) {
    return status(agentsDir, 'installed', null, true)
  }
  if (!managedHooksPresent && complete === 0) {
    return status(
      agentsDir,
      files.some((file) => 'error' in file) ? 'error' : 'not_installed',
      problems.join('; ')
    )
  }
  return status(agentsDir, 'partial', problems.join('; '), managedHooksPresent)
}

function combineLocalStatus(
  agentsDir: string,
  files: AgentFileRead[] | null,
  standalone: AgentHookInstallStatus
): AgentHookInstallStatus {
  const primary =
    files === null
      ? status(agentsDir, 'error', 'Could not read the Kiro agents directory')
      : buildStatus(agentsDir, files)
  if (primary.state === 'error' && primary.detail) {
    const failures = files?.filter((file) => 'error' in file) ?? []
    const unparsable = failures.length > 0 && failures.every((file) => file.unparsable)
    const path = unparsable ? join(agentsDir, failures[0].fileName) : agentsDir
    const error = hooksJsonErrorStatus('kiro', path, primary.detail, unparsable)
    return withKiroStandaloneHooksStatus(error, standalone)
  }
  return withKiroStandaloneHooksStatus(primary, standalone)
}

export class KiroHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getKiroManagedScriptPath(), getManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const agentsDir = getKiroAgentsDir()
    const combined = combineLocalStatus(
      agentsDir,
      readLocalAgentFiles(agentsDir),
      getKiroStandaloneHooksStatus()
    )
    if (!combined.managedHooksPresent || existsSync(getKiroManagedScriptPath())) {
      return combined
    }
    return {
      ...combined,
      state: combined.state === 'error' ? 'error' : 'partial',
      detail: appendKiroStatusDetail(combined.detail, 'Managed hook script missing')
    }
  }

  install(): AgentHookInstallStatus {
    const agentsDir = getKiroAgentsDir()
    const files = readLocalAgentFiles(agentsDir)
    const scriptPath = getKiroManagedScriptPath()
    // Write the script first so no hooks file ever points at a missing file.
    writeManagedScript(scriptPath, getManagedScript())
    const command = getKiroManagedCommand(scriptPath)
    const isManaged = getKiroManagedCommandMatcher()
    const updatedFiles =
      files === null
        ? null
        : files.map((file) => {
            if ('error' in file) {
              return file
            }
            const next = applyManagedKiroHooks(file.config, command, isManaged)
            writeHooksJson(join(agentsDir, file.fileName), next, {
              serialized: serializeKiroAgentConfig(next),
              preserveMode: true
            })
            return { fileName: file.fileName, config: next }
          })
    // V3 applies it to every agent, including the built-in default.
    const standalone = installKiroStandaloneHooks(getKiroStandaloneManagedCommand(scriptPath))
    return combineLocalStatus(agentsDir, updatedFiles, standalone)
  }

  /** SSH hosts execute hooks through sh. */
  async installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    kiroHomeDir?: string
  ): Promise<AgentHookInstallStatus> {
    const agentsDir = getKiroRemoteAgentsDir(remoteHome, kiroHomeDir)
    const scriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/kiro-hook.sh`
    try {
      // Write the script first so no hooks file ever points at a missing file.
      await writeManagedScriptRemote(sftp, scriptPath, getManagedScript('posix'))
      const command = getKiroRemoteManagedCommand(scriptPath)
      const standalone = await installKiroStandaloneHooksRemote(
        sftp,
        getKiroRemoteStandaloneHooksFilePath(remoteHome, kiroHomeDir),
        getKiroRemoteStandaloneManagedCommand(scriptPath)
      )
      const fileNames = ((await listRemoteDirectory(sftp, agentsDir)) ?? [])
        .filter(isKiroAgentConfigFileName)
        .sort()
      if (fileNames.length === 0) {
        return withKiroStandaloneHooksStatus(
          status(agentsDir, 'not_installed', noAgentsDetail(agentsDir)),
          standalone
        )
      }
      const isManaged = getKiroManagedCommandMatcher()
      const files: AgentFileRead[] = []
      for (const fileName of fileNames) {
        const path = pathPosix.join(agentsDir, fileName)
        const text = await readTextFileRemote(sftp, path)
        // Deleted after the listing: same status as the local unreadable-file path.
        const file: AgentFileRead =
          text === null
            ? { fileName, error: 'could not be read' }
            : parseAgentConfig(fileName, text)
        if ('error' in file) {
          files.push(file)
          continue
        }
        const next = applyManagedKiroHooks(file.config, command, isManaged)
        await writeTextFileRemoteAtomic(sftp, path, serializeKiroAgentConfig(next))
        files.push({ fileName, config: next })
      }
      return withKiroStandaloneHooksStatus(buildStatus(agentsDir, files), standalone)
    } catch (err) {
      return status(agentsDir, 'error', errorMessage(err))
    }
  }

  remove(): AgentHookInstallStatus {
    const failed = removeKiroStandaloneHooks()
    const agentsDir = getKiroAgentsDir()
    const files = readLocalAgentFiles(agentsDir)
    if (files === null) {
      return this.getStatus()
    }
    const isManaged = getKiroManagedCommandMatcher()
    for (const file of files) {
      if ('error' in file) {
        continue
      }
      const next = removeManagedKiroHooks(file.config, isManaged)
      if (next !== file.config) {
        writeHooksJson(join(agentsDir, file.fileName), next, {
          serialized: serializeKiroAgentConfig(next),
          preserveMode: true
        })
      }
    }
    const current = this.getStatus()
    return failed && current.state !== 'error'
      ? { ...failed, managedHooksPresent: current.managedHooksPresent }
      : current
  }
}

export const kiroHookService = new KiroHookService()
