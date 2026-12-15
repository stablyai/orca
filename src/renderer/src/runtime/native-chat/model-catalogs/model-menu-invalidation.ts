import { useAppStore } from '@/store/index'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { optionCatalogAgent } from '../../../../../shared/agent-session/options/option-catalog-agent'
import { HOST_MODEL_CATALOG_ACCOUNT_SETTINGS } from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { subscribeHostAgentLaunchSettings } from '../../agent-launch-settings/agent-launch-settings-transport'
import { subscribeRuntimeHostContactRegained } from '../../hosts/connections/runtime-host-contact-regained'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from '../../hosts/capabilities/local-runtime-capabilities'
import {
  observeAntigravityChatSignIn,
  readAntigravityChatCatalogVersion,
  subscribeAntigravityChatSignIns
} from '../../provider-accounts/sign-in/antigravity-chat-sign-in-status'
import {
  readHostStructuredAgentsForRuntime,
  subscribeHostStructuredAgents
} from '../agent-catalogs/host-structured-agents'
import { runtimeEnvironmentContinuityStamp } from '../../rpc/environment-revisions/runtime-environment-revision'

const CLAUDE_ACCOUNT_SETTINGS = [
  'claudeManagedAccounts',
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime'
] as const satisfies readonly (keyof GlobalSettings)[]

const CODEX_ACCOUNT_SETTINGS = [
  'codexManagedAccounts',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime'
] as const satisfies readonly (keyof GlobalSettings)[]

const HOST_SHELL_POLICY_SETTINGS = [
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables',
  'terminalWindowsShell',
  'terminalWindowsPowerShellImplementation',
  'httpProxyUrl',
  'httpProxyBypassRules'
] as const satisfies readonly (keyof GlobalSettings)[]

const PER_AGENT_LAUNCH_SETTINGS = [
  'agentCmdOverrides',
  'agentDefaultEnv',
  'agentDefaultArgs'
] as const satisfies readonly (keyof GlobalSettings)[]

function agentLaunchSettingMap(
  settings: GlobalSettings | null | undefined,
  key: (typeof PER_AGENT_LAUNCH_SETTINGS)[number]
): Readonly<Record<string, unknown>> | undefined {
  return settings?.[key]
}

function affectedAgentsForLocalSettingsChange(
  previous: GlobalSettings | null | undefined,
  next: GlobalSettings | null | undefined
): 'all' | ReadonlySet<string> | null {
  if (
    HOST_SHELL_POLICY_SETTINGS.some((key) => !structuralValuesEqual(next?.[key], previous?.[key]))
  ) {
    return 'all'
  }
  const affected = new Set<string>()
  if (CLAUDE_ACCOUNT_SETTINGS.some((key) => !structuralValuesEqual(next?.[key], previous?.[key]))) {
    affected.add('claude')
  }
  if (CODEX_ACCOUNT_SETTINGS.some((key) => !structuralValuesEqual(next?.[key], previous?.[key]))) {
    affected.add('codex')
  }
  if (!structuralValuesEqual(next?.antigravityChatAuth, previous?.antigravityChatAuth)) {
    affected.add('antigravity')
  }
  for (const key of PER_AGENT_LAUNCH_SETTINGS) {
    const prevMap = agentLaunchSettingMap(previous, key)
    const nextMap = agentLaunchSettingMap(next, key)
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

function localAgentContext(
  settings: GlobalSettings | null | undefined,
  target: RuntimeClientTarget,
  agent?: string
): unknown {
  const shellPolicy = HOST_SHELL_POLICY_SETTINGS.map((key) => settings?.[key])
  if (!agent) {
    return [
      shellPolicy,
      HOST_MODEL_CATALOG_ACCOUNT_SETTINGS.map((key) => settings?.[key]),
      settings?.antigravityChatAuth,
      settings?.agentDefaultArgs,
      readAntigravityChatCatalogVersion(target)
    ]
  }
  const canonical = optionCatalogAgent(agent)
  const account =
    canonical === 'claude'
      ? CLAUDE_ACCOUNT_SETTINGS.map((key) => settings?.[key])
      : canonical === 'codex'
        ? CODEX_ACCOUNT_SETTINGS.map((key) => settings?.[key])
        : canonical === 'antigravity'
          ? [settings?.antigravityChatAuth, readAntigravityChatCatalogVersion(target)]
          : null
  const launchKeys = canonical === agent ? [agent] : [agent, canonical]
  const launch = PER_AGENT_LAUNCH_SETTINGS.map((key) => {
    const map = agentLaunchSettingMap(settings, key)
    return launchKeys.map((entry) => map?.[entry])
  })
  return [shellPolicy, account, launch]
}

export function modelMenuRequestContext(target: RuntimeClientTarget, agent?: string): string {
  const state = useAppStore.getState()
  if (target.kind === 'local') {
    return JSON.stringify(localAgentContext(state.settings, target, agent))
  }
  const status = readRuntimeHostStatusEntry(target.environmentId)
  const canonical = agent ? optionCatalogAgent(agent) : undefined
  return JSON.stringify([
    runtimeEnvironmentContinuityStamp(target.environmentId),
    status?.hostContactEpoch,
    status?.connectionGeneration,
    lastVerifiedRuntimeStatus(status)?.runtimeId,
    ...(!canonical || canonical === 'antigravity'
      ? [readAntigravityChatCatalogVersion(target)]
      : [])
  ])
}

/** Events only; subscriptions live with committed consumers or outstanding requests. */
export function subscribeModelMenuInvalidation(
  target: RuntimeClientTarget,
  invalidate: (agents?: ReadonlySet<string>) => void,
  agent?: string
) {
  const registered = () =>
    readHostStructuredAgentsForRuntime(
      target.kind === 'local'
        ? LOCAL_EXECUTION_HOST_ID
        : toRuntimeExecutionHostId(target.environmentId),
      target.kind === 'local'
        ? null
        : lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(target.environmentId))?.runtimeId
    )
  let agents = registered()
  const stopAgents = subscribeHostStructuredAgents(() => {
    const next = registered()
    if (next !== agents) {
      agents = next
      invalidate()
    }
  })
  let capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  const stopHost =
    target.kind === 'local'
      ? subscribeLocalRuntimeCapabilitiesKnown((next) => {
          if (!structuralValuesEqual(next, capabilities)) {
            capabilities = next
            invalidate()
          }
        })
      : subscribeRuntimeHostContactRegained(target.environmentId, () => invalidate())
  const stopLaunch =
    target.kind === 'environment'
      ? subscribeHostAgentLaunchSettings((owner, mutation) => {
          if (owner.environmentId !== target.environmentId) {
            return
          }
          if (!mutation) {
            invalidate()
          } else if (
            mutation.type === 'command' ||
            mutation.type === 'environment-set' ||
            mutation.type === 'environment-remove'
          ) {
            invalidate(new Set([optionCatalogAgent(mutation.agent)]))
          }
        })
      : undefined
  const watchesAntigravity = !agent || optionCatalogAgent(agent) === 'antigravity'
  let agyCatalogVersion = watchesAntigravity ? readAntigravityChatCatalogVersion(target) : 0
  const stopAgyObserve = watchesAntigravity ? observeAntigravityChatSignIn(target) : undefined
  const stopAgySignIn = watchesAntigravity
    ? subscribeAntigravityChatSignIns(() => {
        const next = readAntigravityChatCatalogVersion(target)
        if (next !== agyCatalogVersion) {
          agyCatalogVersion = next
          invalidate(new Set(['antigravity']))
        }
      })
    : undefined
  let settings = useAppStore.getState().settings
  const stopStore = useAppStore.subscribe((state) => {
    const previous = settings
    settings = state.settings
    if (target.kind !== 'local' || state.settings === previous) {
      return
    }
    const affected = affectedAgentsForLocalSettingsChange(previous, state.settings)
    if (affected === 'all') {
      invalidate()
    } else if (affected) {
      invalidate(affected)
    }
  })
  return () => {
    stopAgents()
    stopHost()
    stopLaunch?.()
    stopAgySignIn?.()
    stopAgyObserve?.()
    stopStore()
  }
}
