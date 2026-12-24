import { homedir } from 'node:os'
import type { AgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import {
  OMP_ENABLED_MODELS_ARGS,
  OMP_MODEL_LIST_ARGS,
  parseOmpEnabledModels
} from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import { runSourceControlPolicyProbe } from '../policies/source-control-policy-probe'
import type {
  DiscoverCommitMessageModelsResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'
import { discoveredModelsResult } from './commit-message-model-discovery-policy'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

// Paired clients stop waiting 15 s after the listing's own limit.
const ENABLED_MODELS_TIMEOUT_MS = 5_000

/** OMP's listing ignores enabledModels, so apply it here; a failed config read keeps every model. */
export async function applyOmpEnabledModels(
  listed: DiscoverCommitMessageModelsResult,
  input: {
    agentId: string
    env: NodeJS.ProcessEnv | undefined
    options: { cwd?: string; wslDistro?: string }
    spawnAgent: SpawnSourceControlAgent
    binary?: string
  },
  spec: AgentModelProbeSpec,
  plan: CommitMessagePlan
): Promise<DiscoverCommitMessageModelsResult> {
  if (input.agentId !== 'omp' || !listed.success || listed.catalogOrigin !== 'probe') {
    return listed
  }
  const { cwd, wslDistro } = input.options
  const prefixArgs = plan.args.slice(0, -OMP_MODEL_LIST_ARGS.length)
  try {
    const { stdout } = await runSourceControlPolicyProbe({
      plan: { ...plan, binary: input.binary ?? plan.binary },
      args: [...prefixArgs, ...OMP_ENABLED_MODELS_ARGS],
      // Native lists are shared across workspaces, so read config from home like OMP's chat listing.
      target: { kind: 'local', cwd: (wslDistro && cwd) || homedir(), env: input.env, wslDistro },
      signal: AbortSignal.timeout(ENABLED_MODELS_TIMEOUT_MS),
      spawnAgent: input.spawnAgent
    }).result
    const patterns = parseOmpEnabledModels(stdout) ?? []
    return discoveredModelsResult(spec, filterOmpModelsByEnabledModels(listed.models, patterns))
  } catch {
    return listed
  }
}
