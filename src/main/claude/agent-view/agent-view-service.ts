import { lstat, readFile, stat } from 'node:fs/promises'
import { nodeFileContentsEqual } from '#shared/file-content/node-file-content-equality'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pendingAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { normalizeAgentHookWriteTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { hasSavedHostClaudeAccount } from '../../claude-accounts/selection/runtime-selection'
import { claudeProfileHomeAccountId } from '../../claude-accounts/profiles/claude-profile-paths'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import {
  CLAUDE_AGENT_VIEW_PLUGIN_FILES,
  claudeAgentViewPluginDir,
  ensureClaudeAgentViewPluginAsync
} from './agent-view-plugin'
import { markerName, ownership } from './agent-view-binding-plan'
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
  private profileBinding?: boolean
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

  reconcile(settings: NavigationSettings, terminalLaunch = false): Promise<void> {
    const admission = settings.agentHookAdmission
    const navigation = settings.claudeSubagentNavigationEnabled !== false
    const enabled = navigation && isAgentStatusHooksEnabledForAgent(settings, 'claude')
    if (
      pendingAgentHookBirthProof() ||
      (admission?.version === 3 &&
        navigation &&
        (admission.phase === 'waiting' ||
          (!enabled &&
            !this.enabled &&
            !settings.disabledTuiAgents?.includes('claude') &&
            (admission.autoOff || settings.agentStatusHooksEnabled !== false))))
    ) {
      return this.tail
    }
    const wasEnabled = this.enabled
    this.enabled = enabled
    // Remember permission across startup so an opt-out before the next terminal still cleans up.
    if (enabled && !terminalLaunch) {
      if (!wasEnabled) {
        this.key = undefined
      }
      return this.tail
    }
    const customConfig = settings.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
    const key = JSON.stringify([enabled, customConfig])
    if (key === this.key) {
      return this.tail
    }
    this.key = key
    this.pluginRoot = undefined
    const generation = ++this.generation
    return this.enqueue(async () => {
      const env = enabled ? await this.deps.loginEnv() : process.env
      // Without Claude, leave its config untouched: neither add the binding nor remove one.
      const writesConfig = !enabled || (await this.deps.claudeOnPath(settings).catch(() => false))
      if (generation === this.generation) {
        this.profileBinding = writesConfig ? enabled : undefined
      }
      const shellEnv = enabled ? undefined : await this.deps.loginEnv({ cachedOnly: !wasEnabled })
      this.defaultConfig =
        env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
      for (const dir of [
        this.defaultConfig,
        shellEnv?.CLAUDE_CONFIG_DIR,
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
        await this.deps.reconcileConfig(
          join(dir, 'settings.json'),
          enabled,
          id ? this.defaultConfig : undefined
        )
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
      if (this.profileBinding !== undefined) {
        await this.deps.reconcileConfig(
          join(dir, 'settings.json'),
          this.profileBinding,
          this.defaultConfig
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
  }): Promise<void> {
    if (
      args.settings?.claudeSubagentNavigationEnabled === false ||
      args.isWsl ||
      !args.launchAgent ||
      normalizeAgentHookWriteTarget(args.launchAgent) !== 'claude' ||
      !isAgentStatusHooksEnabledForAgent(args.settings, args.launchAgent)
    ) {
      return
    }
    await withTimeout(this.reconcile(args.settings ?? {}, true), 3_000, undefined)
  }

  read(configDir = this.defaultConfig): { pluginDir: string; configDir: string } | undefined {
    return this.pluginRoot && this.configs.has(resolve(configDir))
      ? { pluginDir: this.pluginRoot, configDir }
      : undefined
  }

  async readInstalled(configDir = this.defaultConfig) {
    const pluginDir = claudeAgentViewPluginDir(this.userDataPath)
    try {
      for (const [name, content] of Object.entries(CLAUDE_AGENT_VIEW_PLUGIN_FILES)) {
        const file = join(pluginDir, name)
        if (!(await lstat(file)).isFile() || !(await nodeFileContentsEqual(file, content))) {
          return undefined
        }
      }
      const path = join(configDir, markerName)
      const info = await lstat(path)
      if (!info.isFile() || info.size > 1024 * 1024) {
        return undefined
      }
      const marker = JSON.parse(await readFile(path, 'utf8'))
      return marker?.owner === ownership.owner ? { pluginDir, configDir } : undefined
    } catch {
      return undefined
    }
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
