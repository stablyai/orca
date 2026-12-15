import { optionCatalogAgent } from '../../../../../shared/agent-session/options/option-catalog-agent'
import { HOST_MODEL_CATALOG_ACCOUNT_SETTINGS } from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

type SettingKey = keyof GlobalSettings
type MaybeSettings = GlobalSettings | null | undefined
const ACCOUNTS: Readonly<Record<string, readonly SettingKey[]>> = {
  claude: [
    'claudeManagedAccounts',
    'activeClaudeManagedAccountId',
    'activeClaudeManagedAccountIdsByRuntime'
  ],
  codex: [
    'codexManagedAccounts',
    'activeCodexManagedAccountId',
    'activeCodexManagedAccountIdsByRuntime'
  ],
  antigravity: ['antigravityChatAuth']
}
const SHELL_POLICY: readonly SettingKey[] = [
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables',
  'terminalWindowsShell',
  'terminalWindowsPowerShellImplementation',
  'httpProxyUrl',
  'httpProxyBypassRules'
]
const LAUNCH_MAPS = ['agentCmdOverrides', 'agentDefaultEnv', 'agentDefaultArgs'] as const

export const pairedLaunchMutationAgent = (
  mutation: AgentLaunchSettingsMutation | undefined
): string | undefined | null =>
  !mutation
    ? undefined
    : mutation.type === 'command' ||
        mutation.type === 'arguments' ||
        mutation.type === 'user-arguments' ||
        mutation.type === 'environment-set' ||
        mutation.type === 'environment-remove' ||
        (mutation.type === 'launch-choices' && mutation.userArgs !== undefined)
      ? optionCatalogAgent(mutation.agent)
      : null

const mapOf = (
  s: MaybeSettings,
  k: (typeof LAUNCH_MAPS)[number]
): Readonly<Record<string, unknown>> | undefined => s?.[k]
const anyChanged = (keys: readonly SettingKey[], prev: MaybeSettings, next: MaybeSettings) =>
  keys.some((k) => !structuralValuesEqual(next?.[k], prev?.[k]))

export function affectedAgentsForLocalSettingsChange(
  prev: MaybeSettings,
  next: MaybeSettings
): 'all' | ReadonlySet<string> | null {
  if (anyChanged(SHELL_POLICY, prev, next)) {
    return 'all'
  }
  const affected = new Set<string>()
  for (const [agent, keys] of Object.entries(ACCOUNTS)) {
    if (anyChanged(keys, prev, next)) {
      affected.add(agent)
    }
  }
  for (const key of LAUNCH_MAPS) {
    const prevMap = mapOf(prev, key)
    const nextMap = mapOf(next, key)
    if (prevMap === nextMap) {
      continue
    }
    for (const agent of new Set([...Object.keys(prevMap ?? {}), ...Object.keys(nextMap ?? {})])) {
      if (!structuralValuesEqual(nextMap?.[agent], prevMap?.[agent])) {
        affected.add(optionCatalogAgent(agent))
      }
    }
  }
  return affected.size > 0 ? affected : null
}

export function localAgentContext(
  settings: MaybeSettings,
  localCaps: unknown,
  agyVersion: number,
  revisions: readonly number[],
  agent?: string
): unknown {
  const canonical = agent ? optionCatalogAgent(agent) : undefined
  const host = [SHELL_POLICY.map((k) => settings?.[k]), localCaps, revisions]
  if (!canonical) {
    return [
      host,
      HOST_MODEL_CATALOG_ACCOUNT_SETTINGS.map((k) => settings?.[k]),
      settings?.antigravityChatAuth,
      settings?.agentDefaultArgs,
      agyVersion
    ]
  }
  const account = ACCOUNTS[canonical]
    ? [
        ...ACCOUNTS[canonical].map((k) => settings?.[k]),
        ...(canonical === 'antigravity' ? [agyVersion] : [])
      ]
    : null
  const launch = LAUNCH_MAPS.map((key) => {
    const map = mapOf(settings, key)
    return Object.keys(map ?? {})
      .filter((entry) => optionCatalogAgent(entry) === canonical && map?.[entry] !== undefined)
      .sort()
      .map((entry) => [entry, map?.[entry]])
  })
  return [host, account, launch]
}
