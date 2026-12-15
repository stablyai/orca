import { optionCatalogAgent } from '../../../../../shared/agent-session/options/option-catalog-agent'
import { HOST_MODEL_CATALOG_ACCOUNT_SETTINGS } from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

type SettingKey = keyof GlobalSettings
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
  ]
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

const REVISION_MAP_CAP = 512
let nextRevision = 0
const revisions = new Map<string, number>()

function setRevision(key: string, rev: number): void {
  revisions.delete(key)
  revisions.set(key, rev)
  if (revisions.size > REVISION_MAP_CAP) {
    revisions.delete(revisions.keys().next().value!)
  }
}

export function bumpInvalidationRevision(targetKey: string, agents?: ReadonlySet<string>): void {
  const rev = ++nextRevision
  setRevision(targetKey, rev)
  for (const suffix of agents ? [...agents].map(optionCatalogAgent) : ['*']) {
    setRevision(`${targetKey}\0${suffix}`, rev)
  }
}

export const readInvalidationRevisions = (
  targetKey: string,
  canonical?: string
): readonly number[] =>
  canonical
    ? [revisions.get(`${targetKey}\0*`) ?? 0, revisions.get(`${targetKey}\0${canonical}`) ?? 0]
    : [revisions.get(targetKey) ?? 0]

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
  s: GlobalSettings | null | undefined,
  k: (typeof LAUNCH_MAPS)[number]
): Readonly<Record<string, unknown>> | undefined => s?.[k]

const anyChanged = (
  keys: readonly SettingKey[],
  prev: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
) => keys.some((k) => !structuralValuesEqual(next?.[k], prev?.[k]))

export function affectedAgentsForLocalSettingsChange(
  prev: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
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
  if (!structuralValuesEqual(next?.antigravityChatAuth, prev?.antigravityChatAuth)) {
    affected.add('antigravity')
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
  settings: GlobalSettings | null | undefined,
  localCaps: unknown,
  agyVersion: number,
  agent?: string
): unknown {
  const canonical = agent ? optionCatalogAgent(agent) : undefined
  const host = [
    SHELL_POLICY.map((k) => settings?.[k]),
    localCaps,
    readInvalidationRevisions('local', canonical)
  ]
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
    ? ACCOUNTS[canonical].map((k) => settings?.[k])
    : canonical === 'antigravity'
      ? [settings?.antigravityChatAuth, agyVersion]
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
