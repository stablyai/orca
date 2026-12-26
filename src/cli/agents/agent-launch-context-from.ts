import type { AgentContinuationResult } from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentLaunchResult } from '#shared/agent-launch/contracts/agent-launch-intent'
import { AGENT_LAUNCH_CONTEXT_FROM_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { getPresentStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { rewordClientError } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { formatAgentLaunch, getAgentLaunchCapabilities } from './agent-launch-request'

type Flags = Map<string, string | boolean>

export const RETRY_FIRST_ATTEMPT_HINT =
  'A first attempt under this operation ID may already have started an agent: look for it in `orca agent list` before starting another.'

export function readContextFromFlag(flags: Flags): string | undefined {
  const source = getPresentStringFlag(flags, 'context-from')
  if (source !== undefined && flags.has('prompt')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--prompt cannot be combined with --context-from: Orca writes the hand-off prompt from the source itself.'
    )
  }
  return source
}

export async function prepareAgentLaunchContinuation(
  client: RuntimeClient,
  source: string,
  retrying: boolean,
  /** Resolves the caller's --worktree, inside the retry hint: that lookup can fail on the connection too. */
  resolveWorktree?: () => Promise<string>
): Promise<{
  continuation: AgentContinuationResult
  capabilities: readonly string[]
  worktree?: string
}> {
  try {
    const worktree = await resolveWorktree?.()
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities?.includes(AGENT_LAUNCH_CONTEXT_FROM_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot hand an agent session off from the CLI. Update Orca on the execution host, or start the agent with --prompt.'
      )
    }
    const reply = await client.call<AgentContinuationResult>('agent.prepareContinuation', {
      source: normalizeAgentReference(source),
      ...(worktree === undefined ? {} : { worktree })
    })
    return {
      continuation: reply.result,
      capabilities,
      ...(worktree === undefined ? {} : { worktree })
    }
  } catch (error) {
    // A source that ended since the first attempt refuses here, while that attempt may have started an agent.
    if (retrying && error instanceof RuntimeClientError) {
      throw rewordClientError(error, `${error.message} ${RETRY_FIRST_ATTEMPT_HINT}`, error.data)
    }
    throw error
  }
}

export function continuationAgent(continuation: AgentContinuationResult): TuiAgent {
  if (!isTuiAgent(continuation.agent)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Pass --agent <id>: agent ${continuation.orcaSessionId} ran ${continuation.agent}, which the CLI cannot start.`
    )
  }
  return continuation.agent
}

export function formatContinuedAgentLaunch(
  result: AgentLaunchResult & {
    operationId?: string
    continuedFrom: Pick<AgentContinuationResult, 'orcaSessionId' | 'agent' | 'transcriptPath'>
  }
): string {
  const { orcaSessionId, agent, transcriptPath } = result.continuedFrom
  return [
    `continuedFrom: ${orcaSessionId} (${agent}, ${transcriptPath})`,
    formatAgentLaunch(result)
  ].join('\n')
}
