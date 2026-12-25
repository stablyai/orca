// Use session launch resolvers, including missing-program env refresh, for probes so catalogs match the binary/account sessions actually use.

import { acpListingNeedsChatFolder } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import type { AcpModelCatalogProbeDeps } from '../../../acp/discovery/acp-model-catalog-probe'
import type { ClaudeModelCatalogProbeDeps } from '../../../claude/model-catalog/claude-model-catalog-probe'
import type { CodexModelCatalogProbeDeps } from '../../../codex/structured/catalog/codex-model-catalog-probe'
import type { ZcodeModelCatalogProbeDeps } from '../../../zcode/structured/catalog/zcode-model-catalog-probe'
import { resolveZcodeChatCredentials } from '../../../zcode/structured/credentials/zcode-chat-credentials'
import type { AgentModelCatalogDiscovery } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentModelCatalogContext } from '../installation/structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'
import { lazyModelCatalogProbe } from './lazy-model-catalog-probe'

/** Claude's overlay, laid over its base env minus an inherited config dir; absent when none. */
export function claudeLaunchEnvOverlay(
  deps: Pick<StructuredAgentSessionRuntimeDeps, 'resolveAgentLaunchEnv'>
): { resolveEnv?: () => Record<string, string> } {
  const resolve = deps.resolveAgentLaunchEnv
  return resolve ? { resolveEnv: () => resolve('claude') } : {}
}

export function codexModelCatalogDiscovery({
  deps,
  environment
}: StructuredAgentModelCatalogContext): AgentModelCatalogDiscovery {
  const probeDeps: CodexModelCatalogProbeDeps = {
    resolveAccountKind: deps.resolveCodexAccountKind,
    ...(deps.runCodexCatalogSession ? { runSession: deps.runCodexCatalogSession } : {}),
    resolveLaunchArgs: () => deps.resolveLaunchArgs('codex'),
    ...(deps.prepareCodexCatalogProbeHome
      ? { prepareHome: deps.prepareCodexCatalogProbeHome }
      : {}),
    resolveEnvironment: environment.resolveBaseEnvironment,
    resolveSavedEnvironment: () => environment.resolveBaseEnvironment(true),
    resolveEnv: () => deps.resolveAgentLaunchEnv?.('codex') ?? {},
    refreshEnvironmentAfterMiss: environment.refreshAfterMissingProgram,
    ...(deps.resolveCodexCommand ? { resolveCommand: deps.resolveCodexCommand } : {})
  }
  return {
    kind: 'probe',
    // `model/list` marks the account's configured model as its default.
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (
          await import('../../../codex/structured/catalog/codex-model-catalog-probe')
        ).createCodexModelCatalogProbe(probeDeps),
      { legacy: true }
    )
  }
}

/** What every sessionless Claude listing (models, `/` commands) resolves its binary and env from. */
export function claudeListingDeps({
  deps,
  environment
}: StructuredAgentModelCatalogContext): ClaudeModelCatalogProbeDeps {
  return {
    resolveInheritedEnv: environment.resolveBaseEnvironment,
    resolveSavedEnvironment: () => environment.resolveBaseEnvironment(true),
    refreshEnvironmentAfterMiss: environment.refreshAfterMissingProgram,
    resolveAuthPolicy: deps.resolveClaudeAuthPolicy,
    ...(deps.resolveClaudeCommand ? { resolveCommand: deps.resolveClaudeCommand } : {}),
    ...claudeLaunchEnvOverlay(deps)
  }
}

export function claudeModelCatalogDiscovery(
  context: StructuredAgentModelCatalogContext
): AgentModelCatalogDiscovery {
  const probeDeps: ClaudeModelCatalogProbeDeps = {
    ...claudeListingDeps(context),
    resolveLaunchArgs: () => context.deps.resolveLaunchArgs('claude')
  }
  return {
    kind: 'probe',
    // Claude's settings or env can pick a model other than the one its listing recommends.
    listingNamesConfiguredModel: false,
    probe: lazyModelCatalogProbe(
      async () =>
        (
          await import('../../../claude/model-catalog/claude-model-catalog-probe')
        ).createClaudeModelCatalogProbe(probeDeps),
      { legacy: true }
    )
  }
}

export function acpModelCatalogDiscovery(
  spec: AcpLaunchSpec,
  { deps, environment }: StructuredAgentModelCatalogContext
): AgentModelCatalogDiscovery {
  // The probe lists through whichever install, Orca's or the host's, the account launches.
  const listings = [
    spec,
    ...(spec.hostBackend ? [spec.hostBackend.spec, ...(spec.hostBackend.otherSpecs ?? [])] : [])
  ]
    .map(({ modelDiscovery }) => modelDiscovery)
    .filter((discovery) => discovery.kind !== 'unavailable')
  if (listings.length === 0 && spec.modelDiscovery.kind === 'unavailable') {
    return { kind: 'unavailable', reason: spec.modelDiscovery.reason }
  }
  const probeDeps: AcpModelCatalogProbeDeps = {
    resolveEnvironment: environment.resolveBaseEnvironment,
    resolveSavedEnvironment: () => environment.resolveBaseEnvironment(true),
    refreshEnvironmentAfterMiss: environment.refreshAfterMissingProgram,
    dataDirectory: deps.stateDirectory,
    ...(deps.resolveAgentLaunchEnv ? { resolveLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {})
  }
  return {
    kind: 'probe',
    listingNamesConfiguredModel: listings.some((listing) => listing.listingNamesConfiguredModel),
    ...(listings.some(acpListingNeedsChatFolder) ? { listsInChatFolder: true as const } : {}),
    ...(listings.some((listing) => listing.kind === 'session' && listing.listsOnDemand)
      ? { listsOnDemand: true as const }
      : {}),
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('../../../acp/discovery/acp-model-catalog-probe')).createAcpModelCatalogProbe(
          spec,
          probeDeps
        ),
      { legacy: false }
    )
  }
}

export function zcodeModelCatalogDiscovery({
  deps,
  environment
}: StructuredAgentModelCatalogContext): AgentModelCatalogDiscovery {
  const probeDeps: ZcodeModelCatalogProbeDeps = {
    // The per-agent overlay decides which PATH finds zcode; probing the base environment
    // would report the CLI missing where a chat launch would find it.
    resolveEnvironment: () => environment.resolveAgentEnvironment('zcode'),
    resolveCommandSettings: deps.resolveAgentCommandSettings,
    resolveLaunchArgs: () => deps.resolveLaunchArgs('zcode'),
    resolveChatCredentials: () =>
      resolveZcodeChatCredentials({ site: deps.resolveZcodeChatPlanSite?.() })
  }
  return {
    kind: 'probe',
    // The projection names the account's current model alongside the listing.
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (
          await import('../../../zcode/structured/catalog/zcode-model-catalog-probe')
        ).createZcodeModelCatalogProbe(probeDeps),
      { legacy: false }
    )
  }
}
