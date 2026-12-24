import { StringDecoder } from 'node:string_decoder'
import type { AgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import {
  OMP_ENABLED_MODELS_ARGS,
  parseOmpEnabledModels
} from '../../../shared/agent-session/options/model-catalog/omp-model-list-probe'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type {
  DiscoverCommitMessageModelsResult,
  SpawnSourceControlAgent
} from '../source-control-text-generation-types'
import {
  MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES,
  SOURCE_CONTROL_GENERATION_TIMEOUT_MS
} from '../execution/source-control-generation-limits'
import { killSourceControlAgentProcess } from '../execution/source-control-agent-termination'
import { discoveredModelsResult } from './commit-message-model-discovery-policy'
import { filterOmpModelsByEnabledModels } from './omp-enabled-models-filter'

type OmpDiscoveryInput = {
  agentId: TuiAgent
  env: NodeJS.ProcessEnv | undefined
  options: { cwd?: string; wslDistro?: string }
  spawnAgent: SpawnSourceControlAgent
}

type OmpProbeInput = {
  input: OmpDiscoveryInput
  binary: string
  plan: CommitMessagePlan
  env: NodeJS.ProcessEnv | undefined
}

type OmpFinishInput = {
  input: OmpDiscoveryInput
  spec: AgentModelProbeSpec
  result: DiscoverCommitMessageModelsResult
  probe: { binary?: string }
  planned: { ok: true; plan: CommitMessagePlan }
  env: NodeJS.ProcessEnv | undefined
}

/** Applies OMP's effective enabledModels to a successful probe; failures keep the full listing. */
export async function finishOmpModelDiscovery(
  args: OmpFinishInput
): Promise<DiscoverCommitMessageModelsResult> {
  const { input, result, spec, probe, planned, env } = args
  if (args.input.agentId !== 'omp' || !result.success || result.catalogOrigin !== 'probe') {
    return result
  }
  const patterns = await probeOmpEnabledModels({
    input,
    binary: probe.binary ?? planned.plan.binary,
    plan: planned.plan,
    env
  })
  if (!patterns || patterns.length === 0) {
    return result
  }
  return discoveredModelsResult(spec, filterOmpModelsByEnabledModels(result.models, patterns))
}

function probeOmpEnabledModels({
  input,
  binary,
  plan,
  env
}: OmpProbeInput): Promise<string[] | null> {
  return new Promise((resolve) => {
    let child
    try {
      child = input.spawnAgent({
        binary,
        args: OMP_ENABLED_MODELS_ARGS,
        cwd: input.options.cwd,
        env: input.options.wslDistro ? input.env : env,
        commandEnv: plan.env,
        wslDistro: input.options.wslDistro,
        stdinMode: 'ignore',
        useCwdForNative: false
      })
    } catch {
      resolve(null)
      return
    }
    let stdout = ''
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: string[] | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    timer = setTimeout(() => {
      void killSourceControlAgentProcess(child).then(
        () => finish(null),
        () => finish(null)
      )
    }, SOURCE_CONTROL_GENERATION_TIMEOUT_MS)
    const decoder = new StringDecoder('utf8')
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length <= MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES) {
        stdout += decoder.write(chunk)
      }
    })
    child.on('error', () => finish(null))
    child.on('close', (code: number | null) => {
      if (code !== 0) {
        finish(null)
        return
      }
      stdout += decoder.end()
      finish(parseOmpEnabledModels(stdout))
    })
  })
}
