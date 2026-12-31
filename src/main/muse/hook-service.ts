import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import type { ParseError } from 'jsonc-parser'
import type { SFTPWrapper } from 'ssh2'

// Muse allowlists hook environment variables; persist Orca coordinates to preserve attribution.
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import { hooksJsonErrorStatus } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildMuseManagedHooksFile,
  getMuseConfigPath,
  getMuseManagedCommand,
  getMuseManagedCommandMatcher,
  getMuseManagedHooksPath,
  getMuseManagedScriptPath,
  getMuseRemoteConfigPath,
  getMuseRemoteManagedCommand,
  getMuseRemoteManagedHooksPath,
  MUSE_HOOK_EVENTS,
  readManagedMuseHookEvents,
  refreshMuseManagedHooksFile
} from './hook-settings'
import {
  hasOrcaEnvVars,
  MUSE_MANAGED_HOOK_ENV_VARS,
  parseMuseSettingsText,
  readMuseSettingsSource,
  serializeMuseSettings
} from './hook-config-json'
import {
  managedMuseAccountConfigHomes,
  readManagedMuseAccountConfigHomes
} from './muse-managed-account-env'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      buildWindowsCmdPaneEarlyExitLine(),
      buildWindowsAgentHookPostCommand('muse'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('muse'),
    // Reload live coordinates for PTYs surviving restarts; silence source-file races to keep hooks fail-open.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Redirect the entire transport branch and spool failed posts without blocking agents.
    ...buildPosixAgentHookPostCommand('muse').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

function readManagedHooksFile(managedHooksPath: string): string | null {
  try {
    return readFileSync(managedHooksPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? '' : null
  }
}

function settingsError(configPath: string, errors: ParseError[]): AgentHookInstallStatus {
  return hooksJsonErrorStatus(
    'muse',
    configPath,
    'Could not read Muse settings.json',
    errors.length > 0
  )
}

function buildStatus(
  config: Record<string, unknown>,
  pointer: string | undefined,
  managedHooksPath: string,
  managedText: string | null,
  configPath: string
): AgentHookInstallStatus {
  const base = { agent: 'muse' as const, configPath }
  if (managedText === null) {
    return {
      ...base,
      state: 'error',
      managedHooksPresent: false,
      detail: 'Could not read Orca managed hooks file'
    }
  }
  if (pointer !== managedHooksPath) {
    return {
      ...base,
      state: 'not_installed',
      managedHooksPresent: false,
      detail:
        pointer === undefined
          ? null
          : `managed_hooks_path points at ${pointer}, not the Orca managed hooks file`
    }
  }
  const parsed = parseMuseSettingsText(managedText, 'Orca managed Muse hooks')
  const present = readManagedMuseHookEvents(parsed, getMuseManagedCommandMatcher())
  const missing = MUSE_HOOK_EVENTS.filter((event) => !present.has(event))
  const configuredEnv = Array.isArray(config.managed_hooks_env_vars)
    ? config.managed_hooks_env_vars.filter((value): value is string => typeof value === 'string')
    : []
  const missingEnv = MUSE_MANAGED_HOOK_ENV_VARS.filter((name) => !configuredEnv.includes(name))
  let state: AgentHookInstallState
  let detail: string | null
  if (missing.length === 0 && missingEnv.length === 0) {
    state = 'installed'
    detail = null
  } else if (present.size === 0) {
    state = 'not_installed'
    detail = null
  } else {
    state = 'partial'
    detail = [
      missing.length > 0 ? `events: ${missing.join(', ')}` : null,
      missingEnv.length > 0 ? `environment variables: ${missingEnv.join(', ')}` : null
    ]
      .filter(Boolean)
      .join('; ')
  }
  return { ...base, state, managedHooksPresent: present.size > 0, detail }
}

export class MuseHookService {
  async refreshManagedScripts(): Promise<void> {
    const present = await refreshManagedScriptIfPresent(
      getMuseManagedScriptPath(),
      getManagedScript()
    )
    if (present && process.platform === 'win32') {
      await refreshMuseManagedHooksFile()
    }
  }

  getStatus(options?: { configHome?: string }): AgentHookInstallStatus {
    return this.getStatusForPath(getMuseConfigPath(options?.configHome))
  }

  private getStatusForPath(configPath: string): AgentHookInstallStatus {
    const managedHooksPath = getMuseManagedHooksPath()
    const errors: ParseError[] = []
    const source = readMuseSettingsSource(configPath, errors)
    if (!source) {
      return settingsError(configPath, errors)
    }
    const pointer =
      typeof source.config.managed_hooks_path === 'string'
        ? source.config.managed_hooks_path
        : undefined
    return buildStatus(
      source.config,
      pointer,
      managedHooksPath,
      readManagedHooksFile(managedHooksPath),
      configPath
    )
  }

  ensureInstalledForConfigHome(configHome: string): AgentHookInstallStatus {
    const trimmed = configHome.trim()
    if (!trimmed) {
      return this.getStatus()
    }
    const status = this.getStatus({ configHome: trimmed })
    if (status.state === 'installed' && existsSync(getMuseManagedScriptPath())) {
      return status
    }
    return this.install({ configHome: trimmed })
  }

  private installConfigPath(
    configPath: string,
    managedHooksPath: string,
    publishShared: boolean
  ): AgentHookInstallStatus {
    const errors: ParseError[] = []
    const source = readMuseSettingsSource(configPath, errors)
    if (!source) {
      return settingsError(configPath, errors)
    }
    const existingPointer =
      typeof source.config.managed_hooks_path === 'string'
        ? source.config.managed_hooks_path
        : undefined
    if (existingPointer !== undefined && existingPointer !== managedHooksPath) {
      return {
        agent: 'muse',
        state: 'not_installed',
        configPath,
        managedHooksPresent: false,
        detail: `managed_hooks_path points at ${existingPointer}; leaving the user's managed hooks untouched`
      }
    }
    if (publishShared) {
      const scriptPath = getMuseManagedScriptPath()
      const command = getMuseManagedCommand(scriptPath)
      // Publish script/hooks before settings can point at them.
      writeManagedScript(scriptPath, getManagedScript())
      writeHooksJson(
        managedHooksPath,
        { hooks: {} },
        {
          serialized: buildMuseManagedHooksFile(command)
        }
      )
    }
    writeHooksJson(configPath, source.config, {
      serialized: serializeMuseSettings(source.text, managedHooksPath)
    })
    return this.getStatusForPath(configPath)
  }

  install(options?: { configHome?: string }): AgentHookInstallStatus {
    const managedHooksPath = getMuseManagedHooksPath()
    if (options?.configHome !== undefined) {
      const trimmed = options.configHome.trim()
      if (!trimmed) {
        return this.getStatus()
      }
      return this.installConfigPath(getMuseConfigPath(trimmed), managedHooksPath, true)
    }
    let defaultStatus: AgentHookInstallStatus | undefined
    let defaultThrown: unknown
    try {
      defaultStatus = this.installConfigPath(getMuseConfigPath(), managedHooksPath, true)
    } catch (error) {
      defaultThrown = error
    }
    let sharedPublished = defaultStatus?.state === 'installed'
    for (const configHome of managedMuseAccountConfigHomes()) {
      try {
        const profileStatus = this.installConfigPath(
          getMuseConfigPath(configHome),
          managedHooksPath,
          !sharedPublished
        )
        if (profileStatus.state === 'installed') {
          sharedPublished = true
        } else if (profileStatus.state === 'error') {
          console.warn(
            '[muse] Failed to install managed hooks for Muse account:',
            profileStatus.configPath,
            profileStatus.detail
          )
        }
      } catch (error) {
        console.warn('[muse] Failed to install managed hooks for Muse account:', error)
      }
    }
    if (defaultThrown !== undefined) {
      throw defaultThrown
    }
    return defaultStatus!
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getMuseRemoteConfigPath(remoteHome)
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/muse-hook.sh`
    const remoteManagedHooksPath = getMuseRemoteManagedHooksPath(remoteHome)
    try {
      for (let attempt = 0; ; attempt++) {
        const body = await readTextFileRemote(sftp, remoteConfigPath)
        const config = body === null ? {} : parseMuseSettingsText(body, 'remote Muse settings.json')
        if (!config) {
          return {
            agent: 'muse',
            state: 'error',
            configPath: remoteConfigPath,
            managedHooksPresent: false,
            detail: 'Could not parse remote Muse settings.json'
          }
        }
        const existingPointer =
          typeof config.managed_hooks_path === 'string' ? config.managed_hooks_path : undefined
        if (existingPointer !== undefined && existingPointer !== remoteManagedHooksPath) {
          return {
            agent: 'muse',
            state: 'not_installed',
            configPath: remoteConfigPath,
            managedHooksPresent: false,
            detail: `managed_hooks_path points at ${existingPointer}; leaving the user's managed hooks untouched`
          }
        }
        const command = getMuseRemoteManagedCommand(remoteScriptPath)
        // Publish script/hooks before settings can point at them.
        await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
        await writeTextFileRemoteAtomic(
          sftp,
          remoteManagedHooksPath,
          buildMuseManagedHooksFile(command)
        )
        const next = serializeMuseSettings(body, remoteManagedHooksPath)
        // A save after the read is kept; redo the edit on it.
        if (
          !(await writeTextFileRemoteAtomic(sftp, remoteConfigPath, next, { computedFrom: body }))
        ) {
          if (attempt === 2) {
            throw new Error(`${remoteConfigPath} kept changing while Orca updated it`)
          }
          continue
        }
        return {
          agent: 'muse',
          state: 'installed',
          configPath: remoteConfigPath,
          managedHooksPresent: true,
          detail: null
        }
      }
    } catch (err) {
      return {
        agent: 'muse',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: errorMessage(err)
      }
    }
  }

  private removeFromConfigPath(
    configPath: string,
    managedHooksPath: string
  ): AgentHookInstallStatus | null {
    const errors: ParseError[] = []
    const source = readMuseSettingsSource(configPath, errors)
    if (!source) {
      return settingsError(configPath, errors)
    }
    // Builds before the env-var cleanup dropped only the pointer; finish those too.
    const pointer = source.config.managed_hooks_path
    if (pointer === managedHooksPath || (pointer === undefined && hasOrcaEnvVars(source.config))) {
      writeHooksJson(configPath, source.config, {
        serialized: serializeMuseSettings(source.text, undefined)
      })
    }
    return null
  }

  remove(): AgentHookInstallStatus {
    const managedHooksPath = getMuseManagedHooksPath()
    let defaultError: AgentHookInstallStatus | null = null
    let defaultThrown: unknown
    try {
      defaultError = this.removeFromConfigPath(getMuseConfigPath(), managedHooksPath)
    } catch (error) {
      defaultThrown = error
    }
    const { configHomes, incomplete } = readManagedMuseAccountConfigHomes()
    let managedProfileFailed = incomplete
    let firstManagedError: AgentHookInstallStatus | null = null
    for (const configHome of configHomes) {
      try {
        const profileError = this.removeFromConfigPath(
          getMuseConfigPath(configHome),
          managedHooksPath
        )
        if (profileError) {
          managedProfileFailed = true
          firstManagedError ??= profileError
          console.warn(
            '[muse] Failed to remove managed hooks for Muse account:',
            profileError.configPath,
            profileError.detail
          )
        }
      } catch (error) {
        managedProfileFailed = true
        firstManagedError ??= {
          agent: 'muse',
          state: 'error',
          configPath: getMuseConfigPath(configHome),
          managedHooksPresent: true,
          detail: errorMessage(error)
        }
        console.warn('[muse] Failed to remove managed hooks for Muse account:', error)
      }
    }
    if (defaultThrown !== undefined) {
      throw defaultThrown
    }
    if (defaultError) {
      return defaultError
    }
    if (managedProfileFailed) {
      return (
        firstManagedError ?? {
          agent: 'muse',
          state: 'error',
          configPath: getMuseConfigPath(),
          managedHooksPresent: true,
          detail: 'Could not remove Orca managed hooks from all Muse accounts'
        }
      )
    }
    try {
      unlinkSync(managedHooksPath)
    } catch {}
    return this.getStatus()
  }
}

export const museHookService = new MuseHookService()
