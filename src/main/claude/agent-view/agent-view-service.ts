import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  isAgentHookInstallAllowed,
  isAgentHookInstallEnabled,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getAgentLaunchExecutableName } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import {
  reconcileClaudeAgentViewConfig,
  type ClaudeAgentViewReconcileOutcome
} from './agent-view-config'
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
  >
> &
  AgentHookConsentGlobalSettings

export type ClaudeAgentViewCleanupIssue = {
  configPath: string
  detail: string
}

export type ClaudeAgentViewCleanupResult = {
  cleanedDirs: string[]
  unresolved: ClaudeAgentViewCleanupIssue[]
}

type ServiceDeps = {
  reconcileConfig: (
    configPath: string,
    enabled: boolean
  ) => Promise<ClaudeAgentViewReconcileOutcome | void>
  ensurePlugin: typeof ensureClaudeAgentViewPluginAsync
  listProfiles: typeof listClaudeProfileHomesAsync
  loginEnv: typeof resolveLoginShellEnvironment
  claudeOnPath: (settings: NavigationSettings) => Promise<boolean>
  consentActive?: boolean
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
    return isAgentHookInstallAllowed(settings, 'claude', this.deps.consentActive)
  }

  reconcile(settings: NavigationSettings, options: { force?: boolean } = {}): Promise<void> {
    this.latestSettings = settings
    if (!this.isAllowed(settings)) {
      this.key = undefined
      this.enabled = false
      this.writesConfig = false
      this.pluginRoot = undefined
      ++this.generation
      return this.tail
    }
    const enabled =
      settings.claudeSubagentNavigationEnabled !== false &&
      isAgentHookInstallEnabled(settings, 'claude', this.deps.consentActive)
    const customConfig = settings.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
    const key = JSON.stringify([enabled, customConfig])
    if (!options.force && key === this.key) {
      return this.tail
    }
    this.key = key
    this.enabled = enabled
    this.pluginRoot = undefined
    const generation = ++this.generation
    return this.enqueue(async () => {
      const birthProof = pendingAgentHookBirthProof()
      if (birthProof) {
        // Never write Claude settings while a brand-new profile is still proving its baseline.
        await birthProof
      }
      if (generation !== this.generation || !this.isAllowed(this.latestSettings)) {
        return
      }
      const env = enabled ? await this.deps.loginEnv() : process.env
      // Without Claude, leave its config untouched: neither add the binding nor remove one.
      const writesConfig = !enabled || (await this.deps.claudeOnPath(settings).catch(() => false))
      if (generation !== this.generation || !this.isAllowed(this.latestSettings)) {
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
      let hadUnresolved = false
      for (const dir of writesConfig ? this.configs : []) {
        if (generation !== this.generation || !this.isAllowed(this.latestSettings)) {
          return
        }
        const outcome = await this.deps.reconcileConfig(join(dir, 'settings.json'), enabled)
        if (outcome?.status === 'unresolved') {
          hadUnresolved = true
        }
      }
      if (generation !== this.generation || !this.isAllowed(this.latestSettings)) {
        return
      }
      const root = enabled ? await this.deps.ensurePlugin(this.userDataPath) : undefined
      if (generation === this.generation) {
        this.pluginRoot = root
        if (enabled && (!writesConfig || hadUnresolved)) {
          this.key = undefined
        }
      }
    })
  }

  /** Explicit off cleanup across all known Claude homes (including login-shell and custom dirs), preserving malformed files. */
  remove(
    settings?: NavigationSettings,
    options: { keepSharedEntries?: boolean } = {}
  ): Promise<ClaudeAgentViewCleanupResult> {
    if (options.keepSharedEntries) {
      return this.tail.then(() => ({ cleanedDirs: [], unresolved: [] }))
    }
    if (settings !== undefined) {
      this.latestSettings = settings
    }
    this.key = undefined
    this.enabled = false
    this.writesConfig = false
    this.pluginRoot = undefined
    const generation = ++this.generation
    const resultPromise = this.tail.then(async (): Promise<ClaudeAgentViewCleanupResult> => {
      if (generation !== this.generation) {
        return { cleanedDirs: [], unresolved: [] }
      }
      const [loginEnv, profiles] = await Promise.all([
        this.deps.loginEnv().catch(() => ({}) as Record<string, string>),
        this.deps.listProfiles(this.userDataPath).catch(() => [])
      ])
      if (generation !== this.generation) {
        return { cleanedDirs: [], unresolved: [] }
      }
      const customConfig = (settings ?? this.latestSettings)?.agentDefaultEnv?.claude
        ?.CLAUDE_CONFIG_DIR
      const targets = new Set(
        [
          ...this.configs,
          this.defaultConfig,
          join(homedir(), '.claude'),
          process.env.CLAUDE_CONFIG_DIR,
          loginEnv.CLAUDE_CONFIG_DIR,
          customConfig,
          ...profiles
        ]
          .map((dir) => dir?.trim())
          .filter((dir): dir is string => Boolean(dir))
          .map((dir) => resolve(dir))
      )
      const cleanedDirs: string[] = []
      const unresolved: ClaudeAgentViewCleanupIssue[] = []
      for (const dir of targets) {
        if (generation !== this.generation) {
          break
        }
        try {
          const outcome = await this.deps.reconcileConfig(join(dir, 'settings.json'), false)
          if (outcome?.status === 'unresolved') {
            unresolved.push({ configPath: outcome.path, detail: outcome.detail })
          } else {
            cleanedDirs.push(dir)
          }
        } catch (error) {
          unresolved.push({
            configPath: join(dir, 'keybindings.json'),
            detail: error instanceof Error ? error.message : String(error)
          })
        }
      }
      return { cleanedDirs, unresolved }
    })
    this.tail = resultPromise.then(
      () => {},
      () => {}
    )
    return resultPromise
  }

  prepareProfile(configDir: string): Promise<void> {
    const dir = resolve(configDir)
    if (this.configs.has(dir)) {
      return this.tail
    }
    this.configs.add(dir)
    const generation = this.generation
    return this.enqueue(async () => {
      if (
        generation === this.generation &&
        this.writesConfig &&
        this.isAllowed(this.latestSettings)
      ) {
        await this.deps.reconcileConfig(join(dir, 'settings.json'), this.enabled)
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
      !isAgentHookInstallEnabled(args.settings, 'claude', this.deps.consentActive) ||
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
