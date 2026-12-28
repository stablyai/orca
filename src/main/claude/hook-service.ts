import { rmSync } from 'node:fs'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  listClaudeProfileHomes,
  listClaudeProfileHomesAsync
} from '../claude-accounts/profiles/claude-profile-homes'
import type { AgentHookSource } from '../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookTarget,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '../../shared/errors/error-message'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { errorStatus } from '../agent-hooks/installation/managed-agent-hook-status-report'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { getManagedScript } from './hooks/hook-script'
import {
  removeClaudeAgentViewRemote,
  refreshClaudeAgentView,
  removeClaudeAgentView
} from './agent-view/agent-view-install'
import { serializeClaudeAgentViewConfig } from './agent-view/agent-view-config-lock'
import {
  getWindowsClaudeHookExecutablePath,
  getWindowsClaudeHookFileStatus,
  installWindowsClaudeHookExecutable,
  installWindowsClaudeHookFiles,
  refreshWindowsClaudeHookFiles
} from './hooks/windows-hook-files'

import { getManagedStatusLineScript } from './hooks/statusline-script'
// oxfmt-ignore
import { installClaudeManagedStatusLine, retireClaudeManagedStatusLine } from './hooks/statusline-install'
import { refuseProfileAtDefaultHome } from './hooks/claude-profile-hook-target'
import { publishClaudeHookPlugin, removeClaudeHookPlugin } from './hooks/claude-hook-plugin'
import {
  applyManagedHooks,
  CLAUDE_HOOK_SETTINGS,
  getManagedScriptFileName,
  getConfigPath,
  getManagedScriptPath,
  getPosixManagedScriptFileName,
  getRemoteConfigPath,
  getStatusLineInstallMarkerPath,
  getStatusLineScriptFileName,
  getStatusLineScriptPath,
  findManagedEventHookForms,
  removeManagedHooks,
  removeManagedStatusLine,
  type ClaudeCompatibleHookSettings
} from './hooks/hook-settings'
import { claudeAcceptsExecFormHooks } from './cli-capabilities/claude-hook-event-versions'
import {
  getInstalledManagedEventHookForms,
  getManagedEventHook,
  getPosixManagedEventHook
} from './hooks/claude-managed-event-hook'
import { isPosixOnlyHook, isPosixOnlyRemoteHook } from './hooks/posix-only-hook-location'
import {
  getClaudeManagedHookPlan,
  OPENCLAUDE_MANAGED_HOOK_PLAN,
  type ClaudeManagedHookPlan
} from './hooks/claude-managed-hook-events'

type ClaudeHookServiceOptions = {
  agent: AgentHookTarget
  displayName: string
  settings: ClaudeCompatibleHookSettings
  source?: AgentHookSource
  hookPlan?: ClaudeManagedHookPlan
}

type ClaudeHookInstallOptions = {
  claudeVersion?: string
  /** Leaves out Orca's PermissionRequest hook, which disables a variable this host uses. */
  skipsPermissionGuard?: boolean
  spoolClaudeToolEvents?: boolean
  shouldContinue?: () => boolean
}

type ClaudeHookTargetOptions = ClaudeHookInstallOptions & { configDir?: string }

const DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS: ClaudeHookServiceOptions = {
  agent: 'claude',
  displayName: 'Claude',
  settings: CLAUDE_HOOK_SETTINGS
}

// A save made after the read is kept: re-read and redo the edit on it.
const MAX_SETTINGS_WRITE_ATTEMPTS = 3

export class ClaudeHookService {
  private readonly options: ClaudeHookServiceOptions

  constructor(options: ClaudeHookServiceOptions = DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS) {
    this.options = options
  }

  private get usesWindowsEntry(): boolean {
    return process.platform === 'win32' && this.options.agent === 'claude'
  }

  private managedScript(target: 'local' | 'posix' = 'local', spoolTools = false): string {
    const isClaude = this.options.agent === 'claude'
    return getManagedScript(target, {
      source: this.options.source,
      skipExternalClaudeHooks: isClaude,
      decidesPreToolUse: isClaude,
      spoolToolEvents: isClaude && spoolTools
    })
  }

  // Claude version-gates hook events; compatible CLIs use their own fixed plans.
  private managedHookPlan(
    options: ClaudeHookInstallOptions,
    posixScript = process.platform !== 'win32'
  ): ClaudeManagedHookPlan {
    return this.options.agent === 'claude'
      ? getClaudeManagedHookPlan(options.claudeVersion, posixScript, options.skipsPermissionGuard)
      : (this.options.hookPlan ?? OPENCLAUDE_MANAGED_HOOK_PLAN)
  }

  private unparsableSettings(configPath: string, unparsable?: boolean): AgentHookInstallStatus {
    return hooksJsonErrorStatus(
      this.options.agent,
      configPath,
      `Could not parse ${this.options.displayName} settings.json`,
      unparsable
    )
  }

  private settingsKeptChanging(configPath: string): AgentHookInstallStatus {
    return hooksJsonErrorStatus(
      this.options.agent,
      configPath,
      `${configPath} kept changing while Orca updated it`
    )
  }

  getStatus(options: ClaudeHookTargetOptions = {}): AgentHookInstallStatus {
    const refused = refuseProfileAtDefaultHome(this.options, options.configDir)
    if (refused) {
      return refused
    }
    const configPath = getConfigPath(this.options.settings, options.configDir)
    const scriptPath = getManagedScriptPath(this.options.settings)
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return this.unparsableSettings(configPath, unparsable)
    }

    // Count either Windows launcher form: installation falls back to .cmd when the exe cannot be placed.
    const exePath = this.usesWindowsEntry ? getWindowsClaudeHookExecutablePath(scriptPath) : null
    const events = this.managedHookPlan(options).install.map((event) => event.eventName)
    const { missing, matchedForms } = findManagedEventHookForms(config, events, (eventName) =>
      getInstalledManagedEventHookForms(eventName, scriptPath, this.options.settings, exePath)
    )
    const presentCount = matchedForms.length
    const state: AgentHookInstallStatus['state'] =
      missing.length === 0 ? 'installed' : presentCount === 0 ? 'not_installed' : 'partial'
    const detail =
      state === 'partial' ? `Managed hook missing for events: ${missing.join(', ')}` : null
    const status = {
      agent: this.options.agent,
      state,
      configPath,
      managedHooksPresent: presentCount > 0,
      detail
    }
    const exeRegistered = matchedForms.some((form) => form > 0)
    return this.usesWindowsEntry
      ? getWindowsClaudeHookFileStatus(status, scriptPath, exeRegistered)
      : status
  }

  async refreshManagedScripts(): Promise<void> {
    if (this.options.agent === 'claude') {
      const profiles = await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'))
      for (const configDir of [undefined, ...profiles]) {
        await refreshClaudeAgentView(getConfigPath(this.options.settings, configDir)).catch(
          (error: unknown) => {
            console.warn('[agent-hooks] Claude agent view refresh failed', error)
          }
        )
      }
    }
    const scriptPath = getManagedScriptPath(this.options.settings)
    const payload = this.managedScript()
    await (this.usesWindowsEntry
      ? refreshWindowsClaudeHookFiles(scriptPath, payload)
      : refreshManagedScriptIfPresent(scriptPath, payload))
    // Refresh existing statusline scripts without creating new installs.
    await refreshManagedScriptIfPresent(
      getStatusLineScriptPath(this.options.settings),
      getManagedStatusLineScript('local')
    )
  }

  async install(options: ClaudeHookTargetOptions = {}): Promise<AgentHookInstallStatus> {
    const refused = refuseProfileAtDefaultHome(this.options, options.configDir)
    if (refused) {
      return refused
    }
    const configPath = getConfigPath(this.options.settings, options.configDir)
    const scriptPath = getManagedScriptPath(this.options.settings)
    const posixOnly = await isPosixOnlyHook(this.options.agent, configPath, scriptPath)
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options.shouldContinue?.() === false) {
      return this.getStatus(options)
    }
    for (let attempt = 0; attempt < MAX_SETTINGS_WRITE_ATTEMPTS; attempt++) {
      const { raw, config, unparsable } = readHooksJsonWithRaw(configPath)
      if (!config) {
        return this.unparsableSettings(configPath, unparsable)
      }

      const plan = this.managedHookPlan(options)
      const exePath = this.usesWindowsEntry ? installWindowsClaudeHookExecutable(scriptPath) : null
      const hookForm = { execForm: claudeAcceptsExecFormHooks(options.claudeVersion), posixOnly }
      let nextConfig = applyManagedHooks(
        config,
        (eventName) =>
          getManagedEventHook(eventName, scriptPath, this.options.settings, exePath, hookForm),
        getManagedScriptFileName(this.options.settings),
        plan,
        process.platform !== 'win32'
      )
      const payload = this.managedScript()
      if (this.usesWindowsEntry) {
        installWindowsClaudeHookFiles(scriptPath, payload)
      } else {
        writeManagedScript(scriptPath, payload)
      }
      if (options.configDir === undefined) {
        publishClaudeHookPlugin(this.options, nextConfig.hooks ?? {}, plan, scriptPath, exePath)
      }
      let recordStatusLineInstall = (): void => {}
      // Profiles inherit statusLine from the default-home settings copy.
      if (options.configDir === undefined && plan.statusLine === 'install') {
        const installed = installClaudeManagedStatusLine(nextConfig, this.options.settings)
        nextConfig = installed.config
        recordStatusLineInstall = installed.recordInstall
      } else if (options.configDir === undefined && plan.statusLine === 'retire') {
        nextConfig = retireClaudeManagedStatusLine(nextConfig, this.options.settings)
      }
      if (writeHooksJson(configPath, nextConfig, { computedFrom: raw })) {
        recordStatusLineInstall()
        return this.getStatus(options)
      }
    }
    return this.settingsKeptChanging(configPath)
  }

  async installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    options: ClaudeHookInstallOptions = {}
  ): Promise<AgentHookInstallStatus> {
    // Remote hook installation targets POSIX hosts regardless of the client platform.
    const remoteConfigPath = getRemoteConfigPath(remoteHome, this.options.settings)
    const remoteScriptFileName = getPosixManagedScriptFileName(this.options.settings)
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    try {
      const posixOnly = await isPosixOnlyRemoteHook(this.options.agent, sftp, remoteConfigPath)
      for (let attempt = 0; attempt < MAX_SETTINGS_WRITE_ATTEMPTS; attempt++) {
        const { raw, config } = await readHooksJsonRemoteWithRaw(sftp, remoteConfigPath)
        if (!config) {
          return {
            agent: this.options.agent,
            state: 'error',
            configPath: remoteConfigPath,
            managedHooksPresent: false,
            detail: `Could not parse remote ${this.options.displayName} settings.json`
          }
        }

        // Settings resolve HOME at runtime; SFTP writes to the discovered remote home.
        const nextConfig = applyManagedHooks(
          config,
          (eventName) => getPosixManagedEventHook(eventName, remoteScriptPath, posixOnly),
          remoteScriptFileName,
          this.managedHookPlan(options, true),
          true
        )

        // Publish scripts before settings can reference them.
        const script = this.managedScript('posix', options.spoolClaudeToolEvents)
        await writeManagedScriptRemote(sftp, remoteScriptPath, script)
        // Remote relays lack the statusline route, and remote account usage cannot be attributed locally.
        const written = await writeHooksJsonRemote(sftp, remoteConfigPath, nextConfig, {
          computedFrom: raw
        })
        if (!written) {
          continue
        }
        if (this.options.agent === 'claude') {
          await removeClaudeAgentViewRemote(sftp, remoteConfigPath).catch((error: unknown) => {
            console.warn('[agent-hooks] Remote Claude agent view migration failed', error)
          })
        }

        return {
          agent: this.options.agent,
          state: 'installed',
          configPath: remoteConfigPath,
          managedHooksPresent: true,
          detail: null
        }
      }
      return this.settingsKeptChanging(remoteConfigPath)
    } catch (err) {
      return hooksJsonErrorStatus(this.options.agent, remoteConfigPath, errorMessage(err))
    }
  }

  private removeFromConfig(configPath: string): AgentHookInstallStatus | undefined {
    let updated = false
    for (let attempt = 0; !updated && attempt < MAX_SETTINGS_WRITE_ATTEMPTS; attempt++) {
      const { raw, config, unparsable } = readHooksJsonWithRaw(configPath)
      if (!config) {
        return this.unparsableSettings(configPath, unparsable)
      }
      const { config: hooksRemoved, changed: hooksChanged } = removeManagedHooks(
        config,
        getManagedScriptFileName(this.options.settings)
      )
      const { config: nextConfig, changed: statusLineChanged } = removeManagedStatusLine(
        hooksRemoved,
        getStatusLineScriptFileName(this.options.settings)
      )
      updated =
        (!hooksChanged && !statusLineChanged) ||
        writeHooksJson(configPath, nextConfig, { computedFrom: raw })
    }
    if (!updated) {
      return this.settingsKeptChanging(configPath)
    }
    return undefined
  }

  async remove(): Promise<AgentHookInstallStatus> {
    const { agent, settings } = this.options
    removeClaudeHookPlugin(agent)
    const profiles =
      agent === 'claude' ? listClaudeProfileHomes(getAppEnvironment().getPath('userData')) : []
    const remove = async (configDir?: string) => {
      const configPath = getConfigPath(settings, configDir)
      try {
        if (agent !== 'claude') {
          return this.removeFromConfig(configPath)
        }
        // A pending profile copy can still publish its old settings and shortcut.
        return await serializeClaudeAgentViewConfig(configPath, async () => {
          const result = this.removeFromConfig(configPath)
          removeClaudeAgentView(configPath)
          return result
        })
      } catch (error) {
        return errorStatus(agent, error)
      }
    }
    const results = await Promise.all([remove(), ...profiles.map(remove)])
    if (agent === 'claude') {
      try {
        // Explicit uninstall resets opt-out memory for a future re-enable.
        rmSync(getStatusLineInstallMarkerPath(this.options.settings), { force: true })
      } catch {
        // Marker cleanup is best-effort.
      }
    }
    return results.find(Boolean) ?? this.getStatus()
  }
}

export const claudeHookService = new ClaudeHookService()
