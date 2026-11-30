// Use session launch resolvers, including missing-program env refresh, for probes so catalogs match the binary/account sessions actually use.

import {
  openCodeExternalServerUrl,
  OpenCodeServerHttp
} from '../../../opencode/external/opencode-server-http'
import { readOpenCodeServerModels } from '../../../opencode/external/opencode-server-data'
import { openCodeModelId } from '../../../opencode/external/opencode-server-updates'
import { createAcpModelCatalogProbe } from '../../../acp/discovery/acp-model-catalog-probe'
import { acpListingNeedsChatFolder } from '../../../acp/discovery/acp-model-discovery-policy'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import {
  createClaudeModelCatalogProbe,
  type ClaudeModelCatalogProbeDeps
} from '../../../claude/model-catalog/claude-model-catalog-probe'
import { createCodexModelCatalogProbe } from '../../../codex/structured/catalog/codex-model-catalog-probe'
import type {
  AgentModelCatalogDiscovery,
  AgentModelCatalogProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { StructuredAgentModelCatalogContext } from '../installation/structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'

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
  return {
    kind: 'probe',
    // `model/list` marks the account's configured model as its default.
    listingNamesConfiguredModel: true,
    probe: createCodexModelCatalogProbe({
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
    })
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
  return {
    kind: 'probe',
    // Claude's settings or env can pick a model other than the one its listing recommends.
    listingNamesConfiguredModel: false,
    probe: createClaudeModelCatalogProbe({
      ...claudeListingDeps(context),
      resolveLaunchArgs: () => context.deps.resolveLaunchArgs('claude')
    })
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
  const local = createAcpModelCatalogProbe(spec, {
    resolveEnvironment: environment.resolveBaseEnvironment,
    resolveSavedEnvironment: () => environment.resolveBaseEnvironment(true),
    refreshEnvironmentAfterMiss: environment.refreshAfterMissingProgram,
    dataDirectory: deps.stateDirectory,
    ...(deps.resolveAgentLaunchEnv ? { resolveLaunchEnv: deps.resolveAgentLaunchEnv } : {}),
    ...(deps.resolveAgentCommandSettings
      ? { resolveCommandSettings: deps.resolveAgentCommandSettings }
      : {})
  })
  const externalUrl = () =>
    openCodeExternalServerUrl(
      spec.agent,
      deps.resolveAgentCommandSettings?.().openCodeExternalServerUrl
    )
  const external = (url: string, cwd: string | undefined, signal?: AbortSignal) =>
    readOpenCodeServerModels(
      new OpenCodeServerHttp(url, process.env, signal ?? new AbortController().signal),
      cwd
    ).then((models) => ({
      origin: 'probe' as const,
      complete: true,
      models: models
        .filter((model) => model.enabled !== false)
        .map((model) => ({
          id: openCodeModelId(model),
          label: model.name,
          isDefault: false,
          efforts: (model.variants ?? []).map(({ id }) => ({ value: id, label: id }))
        }))
    }))
  const probe: AgentModelCatalogProbe = (home, options) => {
    const url = externalUrl()
    return url
      ? external(url, options?.cwd ?? options?.workspacePath, options?.signal)
      : local(home, options)
  }
  probe.resolve = (home, cwd, lookup, operation, launchDirectory) => {
    const url = externalUrl()
    return url
      ? Promise.resolve({ identity: { url, cwd }, run: (signal) => external(url, cwd, signal) })
      : local.resolve!(home, cwd, lookup, operation, launchDirectory)
  }
  probe.resolveLegacy = (home, operation, lookup) => {
    const url = externalUrl()
    return url
      ? Promise.resolve({ identity: { url }, run: (signal) => external(url, undefined, signal) })
      : local.resolveLegacy!(home, operation, lookup)
  }
  return {
    kind: 'probe',
    listingNamesConfiguredModel: listings.some((listing) => listing.listingNamesConfiguredModel),
    ...(listings.some(acpListingNeedsChatFolder) ? { listsInChatFolder: true as const } : {}),
    ...(listings.some((listing) => listing.kind === 'session' && listing.listsOnDemand)
      ? { listsOnDemand: true as const }
      : {}),
    probe
  }
}
