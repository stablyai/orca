import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type {
  AgentSessionMutationResult,
  AgentSessionOptionResult
} from '../../shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { finishedListingIds } from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { parseCliAgent } from './agent-launch-request'
import { readModelCatalogResponse } from './agent-models'
import { switchChatAgent } from './chat-agent-switch'
import {
  chatListLacksPick,
  chatModelRows,
  modelEffortLevels,
  planChatOptionWrites,
  type ChatModelPick,
  type ChatOptionWrite
} from './chat-model-plan'
import {
  chatRefusalError,
  readChatAgent,
  readChatFence,
  requireChatSessionId
} from './chat-session'

/** One chat's model and effort, never a bot's or the new-chat default: the composer's own per-chat
 *  pick (setOption), or a move to another agent (chat-agent-switch). */
export const chatModelHandler: CommandHandler = async ({ flags, client, json }) => {
  const sessionId = requireChatSessionId(flags, client)
  const model = getPresentNonBlankStringFlag(flags, 'model')
  const effort = getPresentNonBlankStringFlag(flags, 'effort')
  const pick: ChatModelPick = {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
  const agentFlag = getPresentNonBlankStringFlag(flags, 'agent')
  const target = agentFlag === undefined ? undefined : parseChatAgent(agentFlag)
  const text = getPresentStringFlag(flags, 'text')
  try {
    if (target === undefined && model === undefined && effort === undefined) {
      if (text !== undefined) {
        throw textWithoutSwitch()
      }
      await showChatModel(client, sessionId, json)
      return
    }
    const currentAgent = target === undefined ? undefined : await readChatAgent(client, sessionId)
    if (target !== undefined && currentAgent !== undefined && target !== currentAgent) {
      if (!text?.trim()) {
        throw new RuntimeClientError(
          'invalid_argument',
          `This chat runs ${currentAgent}. Orca moves a chat to another agent with a message, as the composer does: pass --text with the message ${target} should get.`
        )
      }
      await switchChatAgent(client, { sessionId, currentAgent, target, pick, text }, json)
      return
    }
    if (text !== undefined) {
      throw textWithoutSwitch()
    }
    if (model === undefined && effort === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        `This chat already runs ${target}. Pass --model or --effort to change it.`
      )
    }
    await setChatModel(client, sessionId, currentAgent, pick, json)
  } catch (error) {
    throw explainChatModelError(error, sessionId)
  }
}

function parseChatAgent(value: string): string {
  const agent = parseCliAgent(value)
  if (!isNativeChatAgent(agent)) {
    throw new RuntimeClientError('capability_unsupported', `${agent} does not run as a chat.`)
  }
  return agent
}

function textWithoutSwitch(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    '--text only goes with --agent naming another agent. A model or effort change takes effect on the next turn; send that with `orca agent send`.'
  )
}

async function showChatModel(client: RuntimeClient, sessionId: string, json: boolean) {
  const response = await client.call<AgentSessionOptionsResult>('agentSession.options', {
    sessionId
  })
  // Shown only; a host without `agent read` still lists the choices.
  const agent = await readChatAgent(client, sessionId).catch(() => null)
  const { current } = response.result
  const result = {
    sessionId,
    agent,
    model: current.model ?? null,
    effort: current.effort ?? null,
    models: chatModelRows(response.result).map((row) => ({
      id: row.id,
      label: row.label,
      isDefault: row.isDefault,
      efforts: modelEffortLevels(row)
    }))
  }
  printResult({ ...response, result }, json, (value) =>
    [
      `Chat ${value.sessionId}${value.agent ? ` runs ${value.agent}` : ''}: model ${value.model ?? '(agent default)'}, effort ${value.effort ?? '(model default)'}.`,
      ...value.models.map(
        (row) =>
          `  ${row.id}${row.isDefault ? ' (default)' : ''}${row.efforts.length > 0 ? `  efforts: ${row.efforts.join(', ')}` : ''}`
      )
    ].join('\n')
  )
}

async function setChatModel(
  client: RuntimeClient,
  sessionId: string,
  agent: string | undefined,
  pick: ChatModelPick,
  json: boolean
) {
  const { fence, runtimeId } = await readChatFence(client, sessionId)
  const response = await client.call<AgentSessionOptionsResult>('agentSession.options', {
    sessionId
  })
  const listingAgent = chatListLacksPick(response.result, pick)
    ? (agent ?? (await readChatAgent(client, sessionId).catch(() => undefined)))
    : undefined
  const listing = listingAgent
    ? await readAgentListing(client, { sessionId, agent: listingAgent, runtimeId })
    : []
  const writes = planChatOptionWrites(response.result, pick, listing)
  const applied: ChatOptionWrite[] = []
  for (const write of writes) {
    const outcome = await setChatOption(client, sessionId, fence, write)
    if (!outcome.ok) {
      throw chatRefusalError(
        outcome.refusal,
        applied.length > 0 ? `Model ${applied[0]?.value} was set, but effort was not: ` : ''
      )
    }
    applied.push(write)
  }
  const { current } = response.result
  const result = {
    sessionId,
    ...(agent ? { agent } : {}),
    model: pick.model ?? current.model ?? null,
    effort: pick.effort ?? current.effort ?? null,
    applied,
    appliesOn: 'next-turn' as const
  }
  printResult({ ...response, result }, json, (value) =>
    value.applied.length === 0
      ? `Chat ${value.sessionId} already uses model ${value.model ?? '(agent default)'}, effort ${value.effort ?? '(model default)'}. Nothing changed.`
      : `Chat ${value.sessionId} uses model ${value.model ?? '(agent default)'}, effort ${value.effort ?? '(model default)'} from its next turn. Only this chat changed.`
  )
}

// The chat's own list can lag its agent's listing; the composer's picker fills it from this same read.
async function readAgentListing(
  client: RuntimeClient,
  { sessionId, agent, runtimeId }: { sessionId: string; agent: string; runtimeId: string }
): Promise<AgentSessionModelOption[]> {
  const catalog = await readModelCatalogResponse(
    client,
    'agentSession.modelCatalog',
    { agent, sessionId, waitForListing: true },
    runtimeId
  )
    .then((read) => read.result)
    .catch(() => null)
  const listed = new Set(catalog ? (finishedListingIds(catalog) ?? []) : [])
  return catalog && catalog.origin !== 'unknown'
    ? catalog.models.filter((row) => listed.has(row.id))
    : []
}

function setChatOption(
  client: RuntimeClient,
  sessionId: string,
  fence: number,
  write: ChatOptionWrite
): Promise<AgentSessionMutationResult<AgentSessionOptionResult>> {
  const fields = { key: write.key, value: write.value }
  return client
    .call<AgentSessionMutationResult<AgentSessionOptionResult>>('agentSession.setOption', {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId,
          fields
        })
      },
      ...fields
    })
    .then((response) => response.result)
}

// The host answers with bare wire codes; say what they mean for this command.
function explainChatModelError(error: unknown, sessionId: string): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required') {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    error.code === 'method_not_found'
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      "This Orca host can't change a chat's model from the CLI. Update Orca on that host, or check that it has chats turned on."
    )
  }
  return error
}
