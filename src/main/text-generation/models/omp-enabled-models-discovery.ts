import { getAgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import {
  OMP_ENABLED_MODELS_ARGS,
  OMP_MODEL_LIST_ARGS,
  parseOmpEnabledModels
} from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import type { CommandTemplateBackslash } from '../../../shared/source-control/ai/generation/commit-message-prompt'
import { resolveGenerationBinary } from '../execution/managed-generation-binary'
import { runSourceControlPolicyProbe } from '../policies/source-control-policy-probe'
import type {
  DiscoverCommitMessageModelsResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'
import { planModelDiscovery } from './commit-message-model-discovery-policy'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

// Paired clients stop waiting 15 s after the listing's own limit.
const ENABLED_MODELS_TIMEOUT_MS = 5_000

type OmpWorkspace = {
  cwd: string
  wslDistro?: string
  env: NodeJS.ProcessEnv | undefined
  agentCommandOverride?: string
  backslash: CommandTemplateBackslash
  spawnAgent: SpawnSourceControlAgent
}

/** Project config and path scopes change OMP's answer, so it is read in the workspace, never cached. */
async function readOmpEnabledModels(workspace: OmpWorkspace): Promise<string[]> {
  const spec = getAgentModelProbeSpec('omp')
  const planned =
    spec && planModelDiscovery(spec, workspace.agentCommandOverride, workspace.backslash)
  if (!planned?.ok) {
    return []
  }
  const { plan } = planned
  const { cwd, env, wslDistro, spawnAgent } = workspace
  const target = { kind: 'local' as const, cwd, env, wslDistro }
  try {
    const binary = await resolveGenerationBinary({
      agentId: 'omp',
      agentCommandOverride: workspace.agentCommandOverride,
      plan,
      target,
      useCwdForNative: true
    })
    if (binary === null) {
      return []
    }
    const { stdout } = await runSourceControlPolicyProbe({
      plan: { ...plan, binary },
      args: [...plan.args.slice(0, -OMP_MODEL_LIST_ARGS.length), ...OMP_ENABLED_MODELS_ARGS],
      target,
      signal: AbortSignal.timeout(ENABLED_MODELS_TIMEOUT_MS),
      spawnAgent
    }).result
    return parseOmpEnabledModels(stdout) ?? []
  } catch {
    return []
  }
}

/** Marks what the workspace's enabledModels leaves out; OMP still runs those, so none is dropped. */
export async function hideModelsOutsideOmpScope(
  listing: Promise<DiscoverCommitMessageModelsResult>,
  workspace: OmpWorkspace
): Promise<DiscoverCommitMessageModelsResult> {
  const [listed, patterns] = await Promise.all([listing, readOmpEnabledModels(workspace)])
  if (!listed.success || listed.catalogOrigin !== 'probe' || patterns.length === 0) {
    return listed
  }
  const enabled = new Set(filterOmpModelsByEnabledModels(listed.models, patterns))
  return {
    ...listed,
    models: listed.models.map((model) => (enabled.has(model) ? model : { ...model, hidden: true }))
  }
}
