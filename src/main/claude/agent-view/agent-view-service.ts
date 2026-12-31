import { mkdir, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pendingAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getAgentLaunchExecutableName } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { hasSavedHostClaudeAccount } from '../../claude-accounts/selection/runtime-selection'
import { claudeProfileHomeAccountId } from '../../claude-accounts/profiles/claude-profile-paths'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { claudeAgentViewPluginDir, ensureClaudeAgentViewPluginAsync } from './agent-view-plugin'
import { getManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import { detectLocalManagedAgentCliPresence } from '../../agent-hooks/installation/local-agent-cli-presence'

type NavigationSettings = Partial<
  Pick<
    GlobalSettings,
    | 'claudeSubagentNavigationEnabled'
    | 'agentStatusHooksEnabled'
    | 'agentHookAdmission'
    | 'disabledTuiAgents'
    | 'agentDefaultEnv'
    | 'agentCmdOverrides'
    | 'claudeManagedAccounts'
  >
>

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
  private deferredUntilLaunch = false
  private writesConfig = false
  private pluginRoot?: string
  private readonly configs = new Set<string>()
  private defaultConfig = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')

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

  reconcile(settings: NavigationSettings, launching = false): Promise<void> {
    const admission = settings.agentHookAdmission
    const navigation = settings.claudeSubagentNavigationEnabled !== false
    const enabled = navigation && isAgentStatusHooksEnabledForAgent(settings, 'claude')
    if (enabled && !launching && !this.enabled) {
      // An opt-out before the next launch must still remove shortcuts from prior sessions.
      this.deferredUntilLaunch = true
      return this.tail
    }
    if (
      pendingAgentHookBirthProof() ||
      (admission?.version === 3 &&
        navigation &&
        (admission.phase === 'waiting' ||
          (!enabled &&
            !this.enabled &&
            !this.deferredUntilLaunch &&
            !settings.disabledTuiAgents?.includes('claude') &&
            (admission.autoOff || settings.agentStatusHooksEnabled !== false))))
    ) {
      return this.tail
    }
    this.deferredUntilLaunch = false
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
      const env = enabled ? await this.deps.loginEnv() : process.env
      // Without Claude, leave its config untouched: neither add the binding nor remove one.
      const writesConfig = !enabled || (await this.deps.claudeOnPath(settings).catch(() => false))
      if (generation === this.generation) {
        this.writesConfig = writesConfig
      }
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
        const id = claudeProfileHomeAccountId(this.userDataPath, dir)
        if (
          id &&
          ((settings.claudeManagedAccounts &&
            !hasSavedHostClaudeAccount(settings.claudeManagedAccounts, id)) ||
            (await stat(dir).then(() => false, isDefinitiveAbsence)))
        ) {
          this.configs.delete(dir)
          continue
        }
        await this.deps.reconcileConfig(join(dir, 'settings.json'), enabled)
      }
      const root = enabled ? await this.deps.ensurePlugin(this.userDataPath) : undefined
      if (generation === this.generation) {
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
      if (this.writesConfig) {
        await this.deps.reconcileConfig(join(dir, 'settings.json'), this.enabled)
      }
    })
  }

  ready(): Promise<void> {
    return this.tail
  }

  async readyForLaunch(args: {
    awaitingHookDecision?: boolean
    settings?: NavigationSettings
    isWsl?: boolean
    launchAgent?: TuiAgent
    launchCommand?: string
  }): Promise<void> {
    if (
      args.awaitingHookDecision &&
      args.settings?.claudeSubagentNavigationEnabled !== false &&
      !args.settings?.disabledTuiAgents?.includes('claude')
    ) {
      const generation = this.generation
      const root = claudeAgentViewPluginDir(this.userDataPath)
      try {
        await mkdir(root, { recursive: true })
        const allowed = isAgentStatusHooksEnabledForAgent(args.settings, 'claude')
        const usable = allowed || !(await readdir(root)).length
        if (generation === this.generation) {
          this.pluginRoot = usable ? root : undefined
        }
      } catch {
        // A missing directory would show a plugin error in Claude.
      }
    }
    if (
      args.settings?.claudeSubagentNavigationEnabled === false ||
      !isAgentStatusHooksEnabledForAgent(args.settings, 'claude') ||
      args.isWsl ||
      (args.launchAgent
        ? args.launchAgent !== 'claude'
        : getAgentLaunchExecutableName(args.launchCommand) !== 'claude')
    ) {
      return
    }
    await withTimeout(this.tail, 200, undefined)
  }

  read(
    configDir = this.defaultConfig,
    awaiting = false
  ): { pluginDir: string; configDir: string } | undefined {
    return this.pluginRoot && (awaiting || this.configs.has(resolve(configDir)))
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
