import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  isAntigravityDiscoveredOnlyEffort,
  parseAntigravityLevelModelId
} from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  classifyAntigravityNonNativeTarget,
  type AntigravityLaunchTarget,
  type AntigravityTargetHostRuntime,
  type NonNativeHostReason
} from './antigravity-launch-target-host'

export type { AntigravityLaunchTarget }

export type AntigravityLaunchEffortResolution =
  | { kind: 'not-needed' }
  | { kind: 'accepted'; acceptedEfforts: readonly string[] }
  | { kind: 'refused'; message: string }

type AntigravityCatalogRuntime = AntigravityTargetHostRuntime &
  Partial<Pick<OrcaRuntimeService, 'structuredAgentModelCatalog'>>

const NON_NATIVE_LABELS: Record<NonNativeHostReason, string> = {
  ssh: 'SSH workspaces',
  wsl: 'Windows WSL workspaces',
  remote: 'workspaces'
}

function nonNativeTargetRefusalMessage(
  model: string,
  effort: string,
  reason: NonNativeHostReason
): string {
  const workspaceLabel = NON_NATIVE_LABELS[reason]
  return `Could not verify whether agent antigravity model ${model} supports effort ${effort} because discovered Antigravity efforts cannot be verified for ${workspaceLabel} outside the native Orca host.`
}

function findDiscoveredAntigravityEfforts(
  models: readonly AgentSessionModelOption[],
  modelId: string,
  effort: string
): readonly string[] | null {
  const exact = models.find((row) => row.id === modelId)
  if (exact) {
    const offered = exact.efforts.map(({ value }) => value)
    return offered.includes(effort) ? offered : null
  }
  const parsed = parseAntigravityLevelModelId(modelId)
  if (!parsed) {
    return null
  }
  const family = models.find((row) => row.id === parsed.family)
  if (
    !family ||
    Boolean(family.levelVariants) !== (parsed.separator === ':') ||
    (parsed.separator === ':' && parsed.level !== effort)
  ) {
    return null
  }
  const offered = family.efforts.map(({ value }) => value)
  return offered.includes(parsed.level) && offered.includes(effort) ? offered : null
}

/** Verify Antigravity discovered-only efforts (e.g. xhigh) against the account model catalog. */
export async function resolveAntigravityLaunchAcceptedEfforts(args: {
  runtime: AntigravityCatalogRuntime
  agent: string
  model?: string
  effort?: string
  target?: AntigravityLaunchTarget
  platform?: NodeJS.Platform
}): Promise<AntigravityLaunchEffortResolution> {
  if (args.agent !== 'antigravity') {
    return { kind: 'not-needed' }
  }
  const model = args.model?.trim()
  const effort = args.effort?.trim()
  if (!model || !isAntigravityDiscoveredOnlyEffort(effort)) {
    return { kind: 'not-needed' }
  }
  const nonNative = await classifyAntigravityNonNativeTarget(
    args.runtime,
    args.target,
    args.platform ?? process.platform
  )
  if (nonNative) {
    return { kind: 'refused', message: nonNativeTargetRefusalMessage(model, effort, nonNative) }
  }
  const catalog = await args.runtime.structuredAgentModelCatalog?.().catch(() => undefined)
  const listing = catalog
    ? await catalog
        .read({ agent: 'antigravity', waitForListing: true, progress: false, verifiedOnly: true })
        .catch(() => null)
    : null
  if (!listing || listing.origin === 'unknown') {
    return {
      kind: 'refused',
      message: `Could not verify whether agent antigravity model ${model} supports effort ${effort} because the Antigravity model catalog is unavailable.`
    }
  }
  const acceptedEfforts = findDiscoveredAntigravityEfforts(listing.models, model, effort)
  if (!acceptedEfforts) {
    return {
      kind: 'refused',
      message: `Agent antigravity model ${model} does not support effort ${effort}.`
    }
  }
  return { kind: 'accepted', acceptedEfforts }
}
