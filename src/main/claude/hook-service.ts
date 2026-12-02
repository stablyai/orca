import { rmSync } from 'node:fs'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
// oxfmt-ignore
import { listClaudeProfileHomes, listClaudeProfileHomesAsync } from '../claude-accounts/profiles/claude-profile-homes'
import type { AgentHookSource } from '../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { SFTPWrapper } from 'ssh2'
// oxfmt-ignore
import type { AgentHookInstallState, AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  readHooksJson,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
// oxfmt-ignore
import { readHooksJsonRemote, writeHooksJsonRemote } from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { getManagedScript } from './hooks/hook-script'
import {
  removeClaudeAgentViewRemote,
  refreshClaudeAgentView,
  removeClaudeAgentView
} from './agent-view/agent-view-install'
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
// oxfmt-ignore
import { getInstalledManagedEventHookForms, getManagedEventHook, getPosixManagedEventHook } from './hooks/claude-managed-event-hook'
// oxfmt-ignore
import { getClaudeManagedHookPlan, OPENCLAUDE_MANAGED_HOOK_PLAN, type ClaudeManagedHookPlan } from './hooks/claude-managed-hook-events'

type ClaudeHookServiceOptions = {
  agent: AgentHookInstallStatus['agent']
  displayName: string
  settings: ClaudeCompatibleHookSettings
  source?: AgentHookSource
  hookPlan?: ClaudeManagedHookPlan
}

type ClaudeHookInstallOptions = {
  claudeVersion?: string
}

type ClaudeHookTargetOptions = ClaudeHookInstallOptions & {
  configDir?: string
}

const DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS: ClaudeHookServiceOptions = {
  agent: 'claude',
  displayName: 'Claude',
  settings: CLAUDE_HOOK_SETTINGS
}

export class ClaudeHookService {
  private readonly options: ClaudeHookServiceOptions

  constructor(options: ClaudeHookServiceOptions = DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS) {
    this.options = options
  }

  private get usesWindowsEntry(): boolean {
    return process.platform === 'win32' && this.options.agent === 'claude'
  }

  private managedScript(target: 'local' | 'posix' = 'local'): string {
    return getManagedScript(target, {
      source: this.options.source,
      skipWhenDevinImportsClaude: this.options.agent === 'claude',
      skipWhenGrokImportsClaude: this.options.agent === 'claude',
      skipWhenCursorImportsClaude: this.options.agent === 'claude',
      decidesPreToolUse: this.options.agent === 'claude'
    })
  }

  // Claude version-gates hook events; compatible CLIs use their own fixed plans.
  private managedHookPlan(options: ClaudeHookInstallOptions): ClaudeManagedHookPlan {
    return this.options.agent === 'claude'
      ? getClaudeManagedHookPlan(options.claudeVersion)
      : (this.options.hookPlan ?? OPENCLAUDE_MANAGED_HOOK_PLAN)
  }

  private unparsableSettings(configPath: string): AgentHookInstallStatus {
    return {
      agent: this.options.agent,
      state: 'error',
      configPath,
      managedHooksPresent: false,
      detail: `Could not parse ${this.options.displayName} settings.json`
    }
  }

  getStatus(options: ClaudeHookTargetOptions = {}): AgentHookInstallStatus {
    const refused = refuseProfileAtDefaultHome(this.options, options.configDir)
    if (refused) {
      return refused
    }
    const configPath = getConfigPath(this.options.settings, options.configDir)
    const scriptPath = getManagedScriptPath(this.options.settings)
    const config = readHooksJson(configPath)
    if (!config) {
      return this.unparsableSettings(configPath)
    }

    // Count either Windows launcher form: installation falls back to .cmd when the exe cannot be placed.
    const exePath = this.usesWindowsEntry ? getWindowsClaudeHookExecutablePath(scriptPath) : null
    const events = this.managedHookPlan(options).install.map((event) => event.eventName)
    const { missing, matchedForms } = findManagedEventHookForms(config, events, (eventName) =>
      getInstalledManagedEventHookForms(eventName, scriptPath, this.options.settings, exePath)
    )
    const presentCount = matchedForms.length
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
    const status = { agent: this.options.agent, state, configPath, managedHooksPresent, detail }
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

  install(options: ClaudeHookTargetOptions = {}): AgentHookInstallStatus {
    const refused = refuseProfileAtDefaultHome(this.options, options.configDir)
    if (refused) {
      return refused
    }
    const configPath = getConfigPath(this.options.settings, options.configDir)
    const scriptPath = getManagedScriptPath(this.options.settings)
    const { config, failureKind } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return { ...this.unparsableSettings(configPath), failureKind }
    }

    const plan = this.managedHookPlan(options)
    const exePath = this.usesWindowsEntry ? installWindowsClaudeHookExecutable(scriptPath) : null
    const execForm = claudeAcceptsExecFormHooks(options.claudeVersion)
    let nextConfig = applyManagedHooks(
      config,
      (eventName) =>
        getManagedEventHook(eventName, scriptPath, this.options.settings, exePath, { execForm }),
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
      const merged = nextConfig.hooks ?? {}
      // applyManagedHooks appends Orca's entry last per event; reuse it so a user's async choice carries over.
      publishClaudeHookPlugin(this.options.agent, () =>
        Object.fromEntries(
          plan.install.map(({ eventName }) => [eventName, merged[eventName].slice(-1)])
        )
      )
    }
    // Profiles inherit statusLine from the default-home settings copy.
    if (options.configDir === undefined && plan.statusLine === 'install') {
      nextConfig = installClaudeManagedStatusLine(nextConfig, this.options.settings)
    } else if (options.configDir === undefined && plan.statusLine === 'retire') {
      nextConfig = retireClaudeManagedStatusLine(nextConfig, this.options.settings)
    }
    writeHooksJson(configPath, nextConfig)
    return this.getStatus(options)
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
      const config = await readHooksJsonRemote(sftp, remoteConfigPath)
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
        (eventName) => getPosixManagedEventHook(eventName, remoteScriptPath),
        remoteScriptFileName,
        this.managedHookPlan(options),
        true
      )

      // Publish scripts before settings can reference them.
      await writeManagedScriptRemote(sftp, remoteScriptPath, this.managedScript('posix'))
      // Remote relays lack the statusline route, and remote account usage cannot be attributed locally.
      await writeHooksJsonRemote(sftp, remoteConfigPath, nextConfig)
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
    } catch (err) {
      return {
        agent: this.options.agent,
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: err instanceof Error ? err.message : String(err)
      }
    }
  }

  remove(): AgentHookInstallStatus {
    removeClaudeHookPlugin(this.options.agent)
    const configPath = getConfigPath(this.options.settings)
    if (!this.stripManagedHooksAt(configPath)) {
      return this.unparsableSettings(configPath)
    }
    if (this.options.agent === 'claude') {
      for (const configDir of [
        undefined,
        ...listClaudeProfileHomes(getAppEnvironment().getPath('userData'))
      ]) {
        const profileConfigPath = getConfigPath(this.options.settings, configDir)
        // Account profiles get their own copy of the hooks at launch; Remove clears those too.
        if (configDir !== undefined) {
          this.stripManagedHooksAt(profileConfigPath)
        }
        removeClaudeAgentView(profileConfigPath)
      }
      try {
        // Explicit uninstall resets opt-out memory for a future re-enable.
        rmSync(getStatusLineInstallMarkerPath(this.options.settings), { force: true })
      } catch {
        // Marker cleanup is best-effort.
      }
    }
    return this.getStatus()
  }

  removeGuestHooks(
    guestHome: string,
    canModify: (path: string) => boolean
  ): AgentHookInstallStatus {
    const configPath = getRemoteConfigPath(guestHome, this.options.settings)
    if (!canModify(configPath)) {
      throw new Error('Claude hooks are redirected outside the guest home.')
    }
    if (!this.stripManagedHooksAt(configPath)) {
      return this.unparsableSettings(configPath)
    }
    return {
      agent: this.options.agent,
      state: 'not_installed',
      configPath,
      managedHooksPresent: false,
      detail: null
    }
  }

  /** For a Remove that lands while an account's setup still runs. */
  removeProfileHooks(configDir: string): void {
    this.stripManagedHooksAt(getConfigPath(this.options.settings, configDir))
  }

  /** Strips Orca's hooks and status line from one settings file; false when it can't be parsed. */
  private stripManagedHooksAt(configPath: string): boolean {
    const config = readHooksJson(configPath)
    if (!config) {
      return false
    }
    const { config: hooksRemoved, changed: hooksChanged } = removeManagedHooks(
      config,
      getManagedScriptFileName(this.options.settings)
    )
    const { config: nextConfig, changed: statusLineChanged } = removeManagedStatusLine(
      hooksRemoved,
      getStatusLineScriptFileName(this.options.settings)
    )
    if (hooksChanged || statusLineChanged) {
      writeHooksJson(configPath, nextConfig)
    }
    return true
  }
}

export const claudeHookService = new ClaudeHookService()
