import { rmSync } from 'node:fs'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  listClaudeProfileHomes as listProfiles,
  listClaudeProfileHomesAsync as listProfilesAsync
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
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  readHooksJsonRemoteWithRaw as readRemote,
  writeHooksJsonRemote as writeRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { getManagedScript } from './hooks/hook-script'
import * as view from './agent-view/agent-view-install'
import * as winHooks from './hooks/windows-hook-files'
import { getManagedStatusLineScript } from './hooks/statusline-script'
// oxfmt-ignore
import { installClaudeManagedStatusLine, retireClaudeManagedStatusLine } from './hooks/statusline-install'
import { refuseProfileAtDefaultHome } from './hooks/claude-profile-hook-target'
import { publishClaudeHookPlugin, removeClaudeHookPlugin } from './hooks/claude-hook-plugin'
import * as hs from './hooks/hook-settings'
import type { ClaudeCompatibleHookSettings } from './hooks/hook-settings'
import { claudeAcceptsExecFormHooks } from './cli-capabilities/claude-hook-event-versions'
import * as ev from './hooks/claude-managed-event-hook'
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
  spoolClaudeToolEvents?: boolean
  shouldContinue?: () => boolean
}
type ClaudeHookTargetOptions = ClaudeHookInstallOptions & { configDir?: string }

const DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS: ClaudeHookServiceOptions = {
  agent: 'claude',
  displayName: 'Claude',
  settings: hs.CLAUDE_HOOK_SETTINGS
}
const MAX_CAS_ATTEMPTS = 3

export class ClaudeHookService {
  constructor(
    private readonly options: ClaudeHookServiceOptions = DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS
  ) {}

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
      ? getClaudeManagedHookPlan(options.claudeVersion, posixScript)
      : (this.options.hookPlan ?? OPENCLAUDE_MANAGED_HOOK_PLAN)
  }

  private unparsable(configPath: string, unparsable?: boolean, remote = false) {
    const label = `${remote ? 'remote ' : ''}${this.options.displayName} settings.json`
    return hooksJsonErrorStatus(
      this.options.agent,
      configPath,
      `Could not parse ${label}`,
      unparsable
    )
  }

  private conflicted(configPath: string): AgentHookInstallStatus {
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
    const { agent, settings } = this.options
    const configPath = hs.getConfigPath(settings, options.configDir)
    const scriptPath = hs.getManagedScriptPath(settings)
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return this.unparsable(configPath, unparsable)
    }
    // Count either Windows launcher form: installation falls back to .cmd when the exe cannot be placed.
    const exePath = this.usesWindowsEntry
      ? winHooks.getWindowsClaudeHookExecutablePath(scriptPath)
      : null
    const events = this.managedHookPlan(options).install.map((event) => event.eventName)
    const { missing, matchedForms } = hs.findManagedEventHookForms(config, events, (e) =>
      ev.getInstalledManagedEventHookForms(e, scriptPath, settings, exePath)
    )
    const presentCount = matchedForms.length
    const state: AgentHookInstallStatus['state'] =
      missing.length === 0 ? 'installed' : presentCount === 0 ? 'not_installed' : 'partial'
    const detail =
      state === 'partial' ? `Managed hook missing for events: ${missing.join(', ')}` : null
    const status = { agent, state, configPath, managedHooksPresent: presentCount > 0, detail }
    const exeRegistered = matchedForms.some((form) => form > 0)
    return this.usesWindowsEntry
      ? winHooks.getWindowsClaudeHookFileStatus(status, scriptPath, exeRegistered)
      : status
  }

  async refreshManagedScripts(): Promise<void> {
    const { agent, settings } = this.options
    if (agent === 'claude') {
      const profiles = await listProfilesAsync(getAppEnvironment().getPath('userData'))
      for (const configDir of [undefined, ...profiles]) {
        await view
          .refreshClaudeAgentView(hs.getConfigPath(settings, configDir))
          .catch((error: unknown) => {
            console.warn('[agent-hooks] Claude agent view refresh failed', error)
          })
      }
    }
    const scriptPath = hs.getManagedScriptPath(settings)
    const payload = this.managedScript()
    await (this.usesWindowsEntry
      ? winHooks.refreshWindowsClaudeHookFiles(scriptPath, payload)
      : refreshManagedScriptIfPresent(scriptPath, payload))
    // Refresh existing statusline scripts without creating new installs.
    await refreshManagedScriptIfPresent(
      hs.getStatusLineScriptPath(settings),
      getManagedStatusLineScript('local')
    )
  }

  async install(options: ClaudeHookTargetOptions = {}): Promise<AgentHookInstallStatus> {
    const refused = refuseProfileAtDefaultHome(this.options, options.configDir)
    if (refused) {
      return refused
    }
    const { agent, settings } = this.options
    const configPath = hs.getConfigPath(settings, options.configDir)
    const scriptPath = hs.getManagedScriptPath(settings)
    const posixOnly = await isPosixOnlyHook(agent, configPath, scriptPath)
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options.shouldContinue?.() === false) {
      return this.getStatus(options)
    }
    const plan = this.managedHookPlan(options)
    const hookForm = { execForm: claudeAcceptsExecFormHooks(options.claudeVersion), posixOnly }
    let exePath: string | null = null
    // Keep a scheduled retirement marker clear across retries if a concurrent edit removes statusLine.
    let commitRetireMarker: () => void = () => {}
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const { raw, config, unparsable } = readHooksJsonWithRaw(configPath)
      if (!config) {
        return this.unparsable(configPath, unparsable)
      }
      if (attempt === 0) {
        exePath = this.usesWindowsEntry
          ? winHooks.installWindowsClaudeHookExecutable(scriptPath)
          : null
        const payload = this.managedScript()
        void (this.usesWindowsEntry
          ? winHooks.installWindowsClaudeHookFiles(scriptPath, payload)
          : writeManagedScript(scriptPath, payload))
      }
      let nextConfig = hs.applyManagedHooks(
        config,
        (eventName) => ev.getManagedEventHook(eventName, scriptPath, settings, exePath, hookForm),
        hs.getManagedScriptFileName(settings),
        plan,
        process.platform !== 'win32'
      )
      let commitInstallMarker: () => void = () => {}
      // Profiles inherit statusLine from the default-home settings copy.
      if (options.configDir === undefined && plan.statusLine === 'install') {
        nextConfig = installClaudeManagedStatusLine(nextConfig, settings, {
          onCommitMarker: (c) => (commitInstallMarker = c)
        })
      } else if (options.configDir === undefined && plan.statusLine === 'retire') {
        nextConfig = retireClaudeManagedStatusLine(nextConfig, settings, {
          onCommitMarker: (c) => (commitRetireMarker = c)
        })
      }
      if (writeHooksJson(configPath, nextConfig, { computedFrom: raw })) {
        commitInstallMarker()
        commitRetireMarker()
        if (options.configDir === undefined) {
          publishClaudeHookPlugin(this.options, nextConfig.hooks ?? {}, plan, scriptPath, exePath)
        }
        return this.getStatus(options)
      }
    }
    return this.conflicted(configPath)
  }

  async installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    options: ClaudeHookInstallOptions = {}
  ): Promise<AgentHookInstallStatus> {
    // Remote hook installation targets POSIX hosts regardless of the client platform.
    const { agent, settings } = this.options
    const remoteConfigPath = hs.getRemoteConfigPath(remoteHome, settings)
    const remoteScriptFileName = hs.getPosixManagedScriptFileName(settings)
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
    const plan = this.managedHookPlan(options, true)
    try {
      const posixOnly = await isPosixOnlyRemoteHook(agent, sftp, remoteConfigPath)
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const snapshot = await readRemote(sftp, remoteConfigPath)
        if (!snapshot.config) {
          return this.unparsable(remoteConfigPath, undefined, true)
        }
        if (attempt === 0) {
          // Publish scripts before settings can reference them.
          await writeManagedScriptRemote(
            sftp,
            remoteScriptPath,
            this.managedScript('posix', options.spoolClaudeToolEvents)
          )
        }
        // Settings resolve HOME at runtime; SFTP writes to the discovered remote home.
        const nextConfig = hs.applyManagedHooks(
          snapshot.config,
          (eventName) => ev.getPosixManagedEventHook(eventName, remoteScriptPath, posixOnly),
          remoteScriptFileName,
          plan,
          true
        )
        // Remote relays lack the statusline route, and remote account usage cannot be attributed locally.
        if (await writeRemote(sftp, remoteConfigPath, nextConfig, { computedFrom: snapshot.raw })) {
          if (agent === 'claude') {
            await view
              .removeClaudeAgentViewRemote(sftp, remoteConfigPath)
              .catch((error: unknown) => {
                console.warn('[agent-hooks] Remote Claude agent view migration failed', error)
              })
          }
          return {
            agent,
            state: 'installed',
            configPath: remoteConfigPath,
            managedHooksPresent: true,
            detail: null
          }
        }
      }
      return this.conflicted(remoteConfigPath)
    } catch (err) {
      return hooksJsonErrorStatus(agent, remoteConfigPath, errorMessage(err))
    }
  }

  remove(): AgentHookInstallStatus {
    const { agent, settings } = this.options
    const configPath = hs.getConfigPath(settings)
    let updated = false
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const { raw, config, unparsable } = readHooksJsonWithRaw(configPath)
      if (!config) {
        return this.unparsable(configPath, unparsable)
      }
      const h = hs.removeManagedHooks(config, hs.getManagedScriptFileName(settings))
      const s = hs.removeManagedStatusLine(h.config, hs.getStatusLineScriptFileName(settings))
      if (
        (!h.changed && !s.changed) ||
        writeHooksJson(configPath, s.config, { computedFrom: raw })
      ) {
        updated = true
        break
      }
    }
    if (!updated) {
      return this.conflicted(configPath)
    }
    removeClaudeHookPlugin(agent)
    if (agent === 'claude') {
      for (const configDir of [
        undefined,
        ...listProfiles(getAppEnvironment().getPath('userData'))
      ]) {
        view.removeClaudeAgentView(hs.getConfigPath(settings, configDir))
      }
      try {
        // Explicit uninstall resets opt-out memory for a future re-enable.
        rmSync(hs.getStatusLineInstallMarkerPath(settings), { force: true })
      } catch {
        // Marker cleanup is best-effort.
      }
    }
    return this.getStatus()
  }
}

export const claudeHookService = new ClaudeHookService()
