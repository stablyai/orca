import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { GitGenerateCommitMessage } from '../../../shared/rpc-contract/source-control/git-params'
import {
  isCustomAgentId,
  type CommitMessageAgentChoice
} from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  requiresAntigravityHeadlessGeneration,
  type AntigravityGenerationRequestInput
} from '../../../shared/source-control/ai/generation/antigravity-headless-generation-requirement'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import {
  ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
} from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { splitWorktreeId } from '../../../shared/worktree/id'
import {
  relayedSourceControlGenerationOperation,
  type RelayedPhoneReplies
} from './relayed-phone-frames'

const antigravityGenerationStatus = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      capabilities: z.array(z.string()).optional()
    })
  })
)

const relayedWorktreeShowReply = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      worktree: z.looseObject({ repoId: z.string() })
    })
  })
)

const relayedRepoListReply = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      repos: z.array(
        z.looseObject({
          id: z.string(),
          sourceControlAi: z.unknown().optional()
        })
      )
    })
  })
)

type RelayVerifyArgs = {
  method: string
  frame: string
  socket: RemoteRuntimePassthroughSocket
  replies: RelayedPhoneReplies
  isCurrent: () => boolean
  timeoutMs: number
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

async function hostSupportsAntigravityGeneration(args: RelayVerifyArgs): Promise<boolean | null> {
  const id = `relay-antigravity-generation:${randomUUID()}`
  const reply = await args.replies.request(
    id,
    () => args.socket.send(JSON.stringify({ id, method: 'status.get' })),
    args.timeoutMs
  )
  if (!args.isCurrent()) {
    return null
  }
  const status = antigravityGenerationStatus.safeParse(reply)
  if (!status.success) {
    throw new Error('Unable to confirm the executing Orca server. Try again.')
  }
  return (
    status.data.result.capabilities?.includes(
      ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY
    ) === true
  )
}

async function readHostRepoOverride(
  args: RelayVerifyArgs,
  worktree: string
): Promise<{ sourceControlAi?: ReturnType<typeof normalizeRepoSourceControlAiOverrides> } | null> {
  let repoId = worktree.startsWith('id:')
    ? (splitWorktreeId(worktree.slice(3))?.repoId ?? null)
    : null
  if (!repoId) {
    const showId = `relay-antigravity-worktree:${randomUUID()}`
    const showReply = await args.replies.request(
      showId,
      () =>
        args.socket.send(
          JSON.stringify({ id: showId, method: 'worktree.show', params: { worktree } })
        ),
      args.timeoutMs
    )
    if (!args.isCurrent()) {
      return null
    }
    const parsedShow = relayedWorktreeShowReply.safeParse(showReply)
    if (!parsedShow.success) {
      throw new Error('Unable to confirm the executing Orca server. Try again.')
    }
    repoId = parsedShow.data.result.worktree.repoId
  }
  const listId = `relay-antigravity-repos:${randomUUID()}`
  const listReply = await args.replies.request(
    listId,
    () => args.socket.send(JSON.stringify({ id: listId, method: 'repo.list', params: {} })),
    args.timeoutMs
  )
  if (!args.isCurrent()) {
    return null
  }
  const parsedList = relayedRepoListReply.safeParse(listReply)
  if (!parsedList.success) {
    throw new Error('Unable to confirm the executing Orca server. Try again.')
  }
  const matched = parsedList.data.result.repos.find((repo) => repo.id === repoId)
  if (!matched || matched.sourceControlAi === undefined) {
    return null
  }
  return { sourceControlAi: normalizeRepoSourceControlAiOverrides(matched.sourceControlAi) }
}

export function verifyRelayedAntigravityGeneration(
  args: RelayVerifyArgs
): Promise<void> | undefined {
  const operation = relayedSourceControlGenerationOperation(args.method)
  if (!operation) {
    return
  }
  const parsed: unknown = JSON.parse(args.frame)
  const rawParams = isRecord(parsed) ? parsed.params : undefined
  // Check raw resolved params before full schema parsing so malformed sibling fields cannot bypass the gate.
  const rawResolved =
    isRecord(rawParams) && isRecord(rawParams.sourceControlAiResolvedParams)
      ? rawParams.sourceControlAiResolvedParams
      : undefined
  if (rawResolved !== undefined) {
    if (rawResolved.agentId !== 'antigravity') {
      return
    }
    return hostSupportsAntigravityGeneration(args).then((supported) => {
      if (supported === false) {
        throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
      }
    })
  }
  return (async () => {
    const supported = await hostSupportsAntigravityGeneration(args)
    if (supported === null || supported) {
      return
    }
    const generation = parseRelayedGenerationInput(rawParams)
    if (!generation) {
      if (rawMentionsAntigravity(rawParams)) {
        throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
      }
      return
    }
    if (requiresAntigravityHeadlessGeneration(operation, generation.input)) {
      throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    }
    // Check host-side repo overrides (which can select Antigravity even when desktop settings pick another agent).
    const repo = await readHostRepoOverride(args, generation.worktree)
    if (!args.isCurrent()) {
      return
    }
    if (repo && requiresAntigravityHeadlessGeneration(operation, generation.input, repo)) {
      throw new Error(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    }
  })()
}
