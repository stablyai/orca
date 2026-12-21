import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  isAgentHookWriteAllowed,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getAgentLaunchExecutableName } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { ensureClaudeAgentViewPluginAsync } from './agent-view-plugin'
import { getManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { detectLocalManagedAgentCliPresence } from '../../agent-hooks/installation/local-agent-cli-presence'
import { pendingAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof'

type NavigationSettings = Partial<
  Pick<
    GlobalSettings,
    | 'claudeSubagentNavigationEnabled'
    | 'agentStatusHooksEnabled'
    | 'disabledTuiAgents'
    | 'agentDefaultEnv'
    | 'agentCmdOverrides'
    | 'agentDefaultSurface'
    | 'nativeChatProviders'
  >
> &
  AgentHookConsentGlobalSettings

type ServiceDeps = {
  reconcileConfig: typeof reconcileClaudeAgentViewConfig
  ensurePlugin: typeof ensureClaudeAgentViewPluginAsync
  listProfiles: typeof listClaudeProfileHomesAsync
  loginEnv: typeof resolveLoginShellEnvironment
  claudeOnPath: (settings: NavigationSettings) => Promise<boolean>
}

// Same presence rule as the managed Claude hooks: no Claude CLI, no writes to its config (#43445).
async function isClaudeOnPath(settings: NavigationSettings): Promise<boolean> {
  const target = getManagedAgentHookTarget('claude')
  if (!target) {
    return false
  }
  const presence = await detectLocalManagedAgentCliPresence([target], settings, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  })
  return presence.claude?.state === 'found'
}

export class ClaudeAgentViewService {
  private tail: Promise<void> = Promise.resolve()
  private key?: string
  private generation = 0
  private enabled = false
  private writesConfig = false
  private pluginRoot?: string
  private readonly configs = new Set<string>()
  private defaultConfig = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  private latestSettings?: NavigationSettings

  constructor(
    private readonly userDataPath: string,
    private readonly deps: ServiceDeps = {
      reconcileConfig: reconcileClaudeAgentViewConfig,
      ensurePlugin: ensureClaudeAgentViewPluginAsync,
      listProfiles: listClaudeProfileHomesAsync,
      loginEnv: resolveLoginShellEnvironment,
      claudeOnPath: isClaudeOnPath
    }
  ) {}

  private isAllowed(settings: NavigationSettings | undefined): boolean {
    return isAgentHookWriteAllowed(settings, 'claude')
  }

  reconcile(settings: NavigationSettings): Promise<void> {
    this.latestSettings = settings
    const enabled =
      settings.claudeSubagentNavigationEnabled !== false &&
      isAgentStatusHooksEnabledForAgent(settings, 'claude')
    if (enabled && !this.isAllowed(settings)) {
      // Only cancel an active or in-flight enable; never cancel a queued disable.
      if (this.enabled) {
        this.key = this.pluginRoot = undefined
        this.enabled = this.writesConfig = false
        ++this.generation
      }
      return this.tail
    }
    const customConfig = settings.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
    const key = JSON.stringify([enabled, customConfig])
    if (key === this.key) {
      return this.tail
    }
    this.key = key
    this.enabled = enabled
    this.pluginRoot = undefined
    const generation = ++this.generation
    return this.enqueue(async () => {
      const birthProof = pendingAgentHookBirthProof()
      if (birthProof) {
        await birthProof
      }
      const stopIfStale = (): boolean => {
        if (generation === this.generation && (!enabled || this.isAllowed(this.latestSettings))) {
          return false
        }
        if (generation === this.generation) {
          this.key = undefined
        }
        return true
      }
      if (stopIfStale()) {
        return
      }
      const env = enabled ? await this.deps.loginEnv() : process.env
      // Without Claude, leave its config untouched: neither add the binding nor remove one.
      const writesConfig =
        !enabled ||
        (await this.deps.claudeOnPath(this.latestSettings ?? settings).catch(() => false))
      if (stopIfStale()) {
        return
      }
      this.writesConfig = writesConfig
      const cachedEnv = enabled ? undefined : await this.deps.loginEnv({ cachedOnly: true })
      this.defaultConfig =
        env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
      for (const dir of [
        this.defaultConfig,
        cachedEnv?.CLAUDE_CONFIG_DIR,
        customConfig,
        ...(await this.deps.listProfiles(this.userDataPath))
      ]) {
        if (dir) {
          this.configs.add(resolve(dir))
        }
      }
      for (const dir of writesConfig ? this.configs : []) {
        if (stopIfStale()) {
          return
        }
        await this.deps.reconcileConfig(
          join(dir, 'settings.json'),
          enabled,
          enabled ? () => !stopIfStale() : undefined
        )
      }
      if (stopIfStale()) {
        return
      }
      const root = enabled ? await this.deps.ensurePlugin(this.userDataPath) : undefined
      if (!stopIfStale()) {
        this.pluginRoot = root
      }
    })
  }

  prepareProfile(configDir: string): Promise<void> {
    const dir = resolve(configDir)
    if (this.configs.has(dir)) {
      return this.tail
    }
    this.configs.add(dir)
    return this.enqueue(async () => {
      if (this.writesConfig && (!this.enabled || this.isAllowed(this.latestSettings))) {
        const enabled = this.enabled
        await this.deps.reconcileConfig(
          join(dir, 'settings.json'),
          enabled,
          enabled ? () => this.enabled && this.isAllowed(this.latestSettings) : undefined
        )
      }
    })
  }

  ready(): Promise<void> {
    return this.tail
  }

  async readyForLaunch(args: {
    settings?: NavigationSettings
    isWsl?: boolean
    launchAgent?: TuiAgent
    launchCommand?: string
  }): Promise<void> {
    if (
      args.settings?.claudeSubagentNavigationEnabled === false ||
      !isAgentStatusHooksEnabledForAgent(args.settings, 'claude') ||
      !this.isAllowed(args.settings) ||
      args.isWsl ||
      (args.launchAgent
        ? args.launchAgent !== 'claude'
        : getAgentLaunchExecutableName(args.launchCommand) !== 'claude')
    ) {
      return
    }
    await withTimeout(this.tail, 200, undefined)
  }

  read(configDir = this.defaultConfig): { pluginDir: string; configDir: string } | undefined {
    return this.pluginRoot && this.configs.has(resolve(configDir))
      ? { pluginDir: this.pluginRoot, configDir }
      : undefined
  }

  private enqueue(run: () => Promise<void>): Promise<void> {
    this.tail = this.tail.then(run).catch((error: unknown) => {
      this.key = undefined
      console.warn('[agent-hooks] Claude subagent navigation reconciliation failed', error)
    })
    return this.tail
  }
}

const services = new Map<string, ClaudeAgentViewService>()

export function getClaudeAgentViewService(
  userDataPath = getAppEnvironment().getPath('userData')
): ClaudeAgentViewService {
  let service = services.get(userDataPath)
  if (!service) {
    service = new ClaudeAgentViewService(userDataPath)
    services.set(userDataPath, service)
  }
  return service
}
