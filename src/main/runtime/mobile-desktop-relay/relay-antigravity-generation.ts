import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { GitGenerateCommitMessage } from '../../../shared/rpc-contract/source-control/git-params'
import {
  isCustomAgentId,
  type CommitMessageAgentChoice
} from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  requiresAntigravityHeadlessGeneration,
  type AntigravityGenerationRequestInput
} from '../../../shared/source-control/ai/generation/antigravity-headless-generation-requirement'
import { ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE } from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { relayedSourceControlGenerationOperation } from './relayed-generation-operation'
import {
  hostSupportsAntigravityGeneration,
  RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS,
  type RelayAntigravityCapabilityCache,
  type RelayAntigravityProbeArgs
} from './relay-antigravity-host-probes'
import { readHostRepoOverride } from './relay-antigravity-repo-override'

export { RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS, type RelayAntigravityCapabilityCache }

type RelayVerifyArgs = RelayAntigravityProbeArgs & {
  method: string
  frame: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseAgentChoice(value: string | null): CommitMessageAgentChoice | null {
  if (value === null) {
    return null
  }
  return isCustomAgentId(value) || isTuiAgent(value) ? value : null
}

function parseRelayedGenerationInput(
  rawParams: unknown
): { worktree: string; input: AntigravityGenerationRequestInput } | null {
  const parsed = GitGenerateCommitMessage.safeParse(rawParams)
  if (!parsed.success) {
    return null
  }
  const { data } = parsed
  return {
    worktree: data.worktree,
    input: {
      ...(data.sourceControlAiResolvedParams
        ? { sourceControlAiResolvedParams: data.sourceControlAiResolvedParams }
        : {}),
      ...(data.sourceControlAi
        ? {
            sourceControlAi: {
              ...data.sourceControlAi,
              agentId: parseAgentChoice(data.sourceControlAi.agentId),
              instructionsByOperation: data.sourceControlAi.instructionsByOperation ?? {},
              selectedModelByAgent: data.sourceControlAi.selectedModelByAgent,
              selectedModelByAgentByHost: data.sourceControlAi.selectedModelByAgentByHost,
              discoveredModelsByAgent: data.sourceControlAi.discoveredModelsByAgent,
              discoveredModelsByAgentByHost: data.sourceControlAi.discoveredModelsByAgentByHost,
              modelOverridesByOperation: data.sourceControlAi.modelOverridesByOperation
            }
          }
        : {}),
      ...(data.commitMessageAi
        ? {
            commitMessageAi: {
              ...data.commitMessageAi,
              agentId: parseAgentChoice(data.commitMessageAi.agentId),
              selectedModelByAgent: data.commitMessageAi.selectedModelByAgent,
              selectedModelByAgentByHost: data.commitMessageAi.selectedModelByAgentByHost,
              discoveredModelsByAgent: data.commitMessageAi.discoveredModelsByAgent,
              discoveredModelsByAgentByHost: data.commitMessageAi.discoveredModelsByAgentByHost
            }
          }
        : {}),
      ...(data.defaultTuiAgent !== undefined ? { defaultTuiAgent: data.defaultTuiAgent } : {}),
      ...(data.commitMessageDiscoveryHostKey !== undefined
        ? { commitMessageDiscoveryHostKey: data.commitMessageDiscoveryHostKey }
        : {})
    }
  }
}

function rawMentionsAntigravity(value: unknown, depth = 0): boolean {
  if (depth > 4 || !isRecord(value)) {
    return false
  }
  if (value.agentId === 'antigravity' || value.defaultTuiAgent === 'antigravity') {
    return true
  }
  for (const nested of Object.values(value)) {
    if (isRecord(nested) && rawMentionsAntigravity(nested, depth + 1)) {
      return true
    }
  }
  return false
}

export function verifyRelayedAntigravityGeneration(
  args: RelayVerifyArgs
): Promise<void> | undefined {
  const operation = relayedSourceControlGenerationOperation(args.method)
  if (!operation) {
    return
  }
  if (args.signal?.aborted) {
    return Promise.reject(new Error('The relayed request was cancelled.'))
  }
  const parsed: unknown = JSON.parse(args.frame)
  const rawParams = isRecord(parsed) ? parsed.params : undefined
  const budgetMs = Math.min(args.timeoutMs, RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS)
  const deadline = Date.now() + budgetMs
  const remainingMs = (): number => Math.max(0, deadline - Date.now())

  // Check raw resolved params before full schema parsing so malformed sibling fields cannot bypass the gate.
  const rawResolved =
    isRecord(rawParams) && isRecord(rawParams.sourceControlAiResolvedParams)
      ? rawParams.sourceControlAiResolvedParams
      : undefined
  if (rawResolved !== undefined) {
    if (rawResolved.agentId !== 'antigravity') {
      return
    }
    if (args.capabilityCache?.antigravityHeadlessSupported === true) {
      return
    }
    return hostSupportsAntigravityGeneration(args, remainingMs).then((support) => {
      if (support?.supported === false) {
        throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
      }
    })
  }
  if (args.capabilityCache?.antigravityHeadlessSupported === true) {
    return
  }
  return (async () => {
    const support = await hostSupportsAntigravityGeneration(args, remainingMs)
    if (support === null || support.supported) {
      return
    }
    const generation = parseRelayedGenerationInput(rawParams)
    if (!generation) {
      if (rawMentionsAntigravity(rawParams)) {
        throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
      }
      return
    }
    // Host repo action overrides take precedence over global desktop defaults on the executing host.
    const repo = await readHostRepoOverride(
      args,
      generation.worktree,
      support.runtimeId,
      remainingMs
    )
    if (!args.isCurrent()) {
      return
    }
    if (requiresAntigravityHeadlessGeneration(operation, generation.input, repo)) {
      throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    }
  })()
}
