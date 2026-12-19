import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type {
  AgentSessionMutationResult,
  AgentSessionSendResult
} from '../../shared/agent-session/agent-session-wire'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY as SWITCH_CAPABILITY } from '../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { listedCatalog, readModelCatalogResponse } from './agent-models'
import { planAgentSwitchOptions, type ChatModelPick } from './chat-model-plan'
import { chatRefusalError, readChatFence, readChatWorkspaceSelector } from './chat-session'

const HostStatus = z.object({ capabilities: z.array(z.string()).optional() })

/** Another agent: the composer's agent pick carried on a message (send + targetSelection). */
export async function switchChatAgent(
  client: RuntimeClient,
  input: {
    sessionId: string
    currentAgent: string
    target: string
    pick: ChatModelPick
    text: string
  },
  json: boolean
) {
  const { sessionId, currentAgent, target, pick, text } = input
  const { fence, runtimeId } = await readChatFence(client, sessionId)
  let options: Record<string, string> | undefined
  if (pick.model !== undefined || pick.effort !== undefined) {
    // The chat's sessionId would scope this read to its current agent's host, which lists no other agent.
    const worktree = await readChatWorkspaceSelector(client, sessionId)
    const catalog = listedCatalog(
      target,
      (
        await readModelCatalogResponse(
          client,
          'agentSession.modelCatalog',
          { agent: target, ...(worktree ? { worktree } : {}), waitForListing: true },
          runtimeId
        )
      ).result
    )
    const listed = new Set(finishedListingIds(catalog) ?? [])
    options = planAgentSwitchOptions(
      target,
      catalog.models.filter((row) => listed.has(row.id)),
      pick
    )
  }
  const targetSelection = { agent: target, ...(options ? { options } : {}) }
  // A switching send always queues behind a running turn, so it needs no `delivery`.
  const params = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: fence,
    body: structuredAgentSessionSendBody(text, []),
    targetSelection
  })
  const response = await client
    .call<AgentSessionMutationResult<AgentSessionSendResult>>('agentSession.send', params, {
      requestSelection: {
        // A host without switching drops targetSelection and would hand the message to the old agent.
        paramsForStatus: (raw) => {
          if (!HostStatus.safeParse(raw).data?.capabilities?.includes(SWITCH_CAPABILITY)) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              "This Orca host can't move a chat to another agent. Update Orca on that host. Nothing was sent."
            )
          }
          return params
        }
      }
    })
    .catch((error: unknown) => {
      throw sendOutcomeUnknown(error, sessionId)
    })
  if (!response.result.ok) {
    throw chatRefusalError(response.result.refusal, 'Nothing was sent: ')
  }
  const sent = response.result.value
  const result = {
    sessionId,
    fromAgent: currentAgent,
    targetSelection,
    clientMessageId: sent.clientMessageId,
    delivery: 'queued' in sent ? ('queued' as const) : ('submitted' as const)
  }
  const picked = [options?.model, options?.effort && `effort ${options.effort}`].filter(Boolean)
  printResult({ ...response, result }, json, (value) =>
    [
      `Sent. Chat ${value.sessionId} moves from ${value.fromAgent} to ${target}${picked.length > 0 ? ` (${picked.join(', ')})` : ''} when this message is handed over${value.delivery === 'queued' ? ', after its current turn' : ''}; Orca carries the conversation over.`,
      `Check it with: orca agent read ${value.sessionId}`
    ].join('\n')
  )
}

// The send may have reached the chat before the reply was lost.
function sendOutcomeUnknown(error: unknown, sessionId: string): unknown {
  return error instanceof RuntimeClientError &&
    ['runtime_timeout', 'runtime_unavailable', 'operation_unknown'].includes(error.code)
    ? new RuntimeClientError(
        error.code,
        `${error.message} The message may have been sent. Check with \`orca agent read ${sessionId}\` before running this again.`
      )
    : error
}
