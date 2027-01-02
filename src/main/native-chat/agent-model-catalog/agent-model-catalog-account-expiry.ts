import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentModelCatalogStore } from './agent-model-catalog-store'

const ACCOUNT_SETTINGS = {
  claudeManagedAccounts: 'claude',
  activeClaudeManagedAccountId: 'claude',
  activeClaudeManagedAccountIdsByRuntime: 'claude',
  codexManagedAccounts: 'codex',
  activeCodexManagedAccountId: 'codex',
  activeCodexManagedAccountIdsByRuntime: 'codex'
} satisfies Partial<Record<keyof GlobalSettings, string>>

function onlySignedOutAtChanged(
  before: readonly { signedOutAt?: number }[] | undefined,
  after: readonly { signedOutAt?: number }[] | undefined
): boolean {
  if (!before || !after || before.length !== after.length) {
    return false
  }
  return before.every((prev, index) => {
    const next = after[index]
    if (prev === next) {
      return true
    }
    const { signedOutAt: _p, ...prevRest } = prev
    const { signedOutAt: _n, ...nextRest } = next
    return JSON.stringify(prevRest) === JSON.stringify(nextRest)
  })
}

/** Account changes invalidate probe answers even when the account path stays the same. */
function expireAgentModelCatalogFailuresForSettings(
  store: Pick<AgentModelCatalogStore, 'expireScopes'>,
  updates: Partial<GlobalSettings>,
  previous?: Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>
): void {
  const agents = new Set(
    Object.entries(ACCOUNT_SETTINGS)
      .filter(([key]) => {
        if (!(key in updates)) {
          return false
        }
        if (key === 'claudeManagedAccounts' || key === 'codexManagedAccounts') {
          return !onlySignedOutAtChanged(previous?.[key], updates[key])
        }
        return true
      })
      .map(([, agent]) => agent)
  )
  for (const agent of agents) {
    store.expireScopes(agent)
  }
}

// The settings that pick the binary and environment an agent's probe and chats launch with.
type AgentLaunchSettings = Partial<
  Pick<
    GlobalSettings,
    | 'agentCmdOverrides'
    | 'agentDefaultEnv'
    | 'agentDefaultArgs'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
    | 'terminalWindowsShell'
    | 'terminalWindowsPowerShellImplementation'
    | 'httpProxyUrl'
    | 'httpProxyBypassRules'
    | 'zcodePlanKeyUsageOnly'
  >
>

function launchKeys(
  settings: AgentLaunchSettings & { agentDefaultArgs?: Partial<Record<string, string>> }
): Map<string, string> {
  const commands = new Map<string, string | undefined>(
    Object.entries(settings.agentCmdOverrides ?? {})
  )
  const envs = new Map<string, Record<string, string> | undefined>(
    Object.entries(settings.agentDefaultEnv ?? {})
  )
  const keys = new Map<string, string>()
  for (const agent of new Set([
    ...commands.keys(),
    ...envs.keys(),
    ...Object.keys(settings.agentDefaultArgs ?? {})
  ])) {
    const env = Object.entries(envs.get(agent) ?? {}).sort(([a], [b]) => a.localeCompare(b, 'en'))
    keys.set(
      agent,
      JSON.stringify([commands.get(agent) ?? null, env, settings.agentDefaultArgs?.[agent]])
    )
  }
  return keys
}

function agentsWithChangedLaunchSettings(
  previous: AgentLaunchSettings,
  next: AgentLaunchSettings
): string[] {
  const before = launchKeys(previous)
  const after = launchKeys(next)
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (agent) => before.get(agent) !== after.get(agent)
  )
}

type AgentExpirySettings = AgentLaunchSettings &
  Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>

/** Account and launch-setting changes retain display while requiring rediscovery. */
export function createAgentModelCatalogSettingsExpiry(
  store: Pick<AgentModelCatalogStore, 'expireScopes' | 'expireAgent' | 'expireLaunchScopes'> &
    Partial<Pick<AgentModelCatalogStore, 'clearAgentUnavailable'>>,
  initial: AgentExpirySettings
): (updates: Partial<GlobalSettings>, settings: AgentExpirySettings) => void {
  let launch = initial
  return (updates, settings) => {
    expireAgentModelCatalogFailuresForSettings(store, updates, launch)
    const environment = (value: AgentLaunchSettings): string =>
      JSON.stringify([
        value.nativeChatInheritShellEnvironment,
        value.nativeChatShellEnvironmentVariables,
        value.terminalWindowsShell,
        value.terminalWindowsPowerShellImplementation,
        value.httpProxyUrl,
        value.httpProxyBypassRules
      ])
    if (environment(launch) !== environment(settings)) {
      store.expireLaunchScopes()
    }
    const next = settings
    const expired = new Set<string>()
    for (const agent of agentsWithChangedLaunchSettings(launch, next)) {
      store.expireAgent(agent)
      expired.add(agent)
    }
    if ((launch.zcodePlanKeyUsageOnly === true) !== (next.zcodePlanKeyUsageOnly === true)) {
      if (!expired.has('zcode')) {
        store.expireAgent('zcode')
      }
      store.clearAgentUnavailable?.('zcode', 'notSignedIn')
    }
    launch = next
  }
}
