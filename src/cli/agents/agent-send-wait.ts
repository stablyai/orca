import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendResult,
  type AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'

/** `orca agent send` and `orca agent wait`: one message into a chat, then the end of its turn. */
export const AGENT_SEND_WAIT_HANDLERS: Record<string, CommandHandler> = {
  'agent send': async ({ flags, client, json }) => {
    const retryRequest = readRetryRequestFlag(flags)
    const params = {
      id: getRequiredStringFlag(flags, 'id'),
      text: getRequiredStringFlag(flags, 'text'),
      ...(flags.get('now') === true ? { now: true } : {})
    }
    const response = await client
      .call<AgentSendResult>(
        'agent.send',
        params,
        // An explicit retry may only replay its receipt; with none left on the host it sends nothing.
        retryRequest ? { orchestrationRequestId: retryRequest, orchestrationReplayOnly: true } : {}
      )
      .catch((error: unknown) => {
        throw agentSendError(error, client)
      })
    const result = response.result
    if (result.status === 'refused') {
      throw new RuntimeClientError(result.code, `${result.message} Nothing was sent.`)
    }
    printResult(response, json, (accepted) => formatAgentSend(accepted, client))
  },
  'agent wait': async ({ flags, client, json }) => {
    const seconds = getOptionalPositiveIntegerFlag(flags, 'timeout')
    if (seconds !== undefined && seconds * 1000 > AGENT_WAIT_MAX_MS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout can be at most ${AGENT_WAIT_MAX_MS / 1000} seconds.`
      )
    }
    const timeoutMs = seconds === undefined ? AGENT_WAIT_DEFAULT_MS : seconds * 1000
    const response = await client
      .call<AgentWaitResult>(
        'agent.wait',
        { requestId: getRequiredStringFlag(flags, 'request-id'), timeoutMs },
        { timeoutMs: timeoutMs + AGENT_WAIT_CLIENT_GRACE_MS }
      )
      .catch((error: unknown) => {
        throw agentMethodMissing(error, client, 'wait', '')
      })
    printResult(response, json, (result) => formatAgentWait(result, environmentFlag(client)))
    process.exitCode =
      response.result.status === 'done' ? 0 : response.result.status === 'timed_out' ? 2 : 1
  }
}

// The send may have been admitted before these; any other failure is the host's own answer.
const SEND_OUTCOME_UNKNOWN_CODES = new Set([
  'runtime_timeout',
  'runtime_unavailable',
  'operation_unknown'
])

// The host answers just after its own deadline; the client waits that much longer.
const AGENT_WAIT_CLIENT_GRACE_MS = 10_000

function hostName(client: RuntimeClient): string {
  return client.environmentSelector ?? 'this computer'
}

/** A host that predates the verb, named so the user knows which Orca to update. */
function agentMethodMissing(
  error: unknown,
  client: RuntimeClient,
  verb: 'send' | 'wait',
  tail: string
): unknown {
  // An older host also refuses a replay-only retry's contract before looking the method up.
  return error instanceof RuntimeClientError &&
    (error.code === 'method_not_found' || error.code === 'orchestration_migration_required')
    ? new RuntimeClientError(
        'incompatible_runtime',
        `This Orca host doesn't have \`orca agent ${verb}\` yet. Update Orca on ${hostName(client)}.${tail}`
      )
    : error
}

function agentSendError(error: unknown, client: RuntimeClient): unknown {
  const missing = agentMethodMissing(error, client, 'send', ' Nothing was sent.')
  if (missing !== error || !(error instanceof RuntimeClientError)) {
    return missing
  }
  const data: unknown = error.data
  const requestId =
    typeof data === 'object' &&
    data !== null &&
    'orchestrationRequestId' in data &&
    typeof data.orchestrationRequestId === 'string'
      ? data.orchestrationRequestId
      : undefined
  // The reply was lost or unknown: only a replay of this request can say what happened.
  return requestId && SEND_OUTCOME_UNKNOWN_CODES.has(error.code)
    ? new RuntimeClientError(
        error.code,
        `${error.message.replace(/ Orchestration mutation request ID: \S+$/, '')} The message may have been accepted. Rerun the exact command with \`--retry-request ${requestId}\`; it only replays this send and never sends twice.`,
        data
      )
    : error
}

function formatAgentSend(result: AgentSendResult, client: RuntimeClient): string {
  if (result.status !== 'accepted') {
    return ''
  }
  const { receipt } = result
  const where =
    receipt.delivery === 'admitted_queued'
      ? 'queued behind its current turn'
      : 'handed to the agent'
  const environment = environmentFlag(client)
  return [
    `Accepted by ${ORCA_SESSION_ADDRESS_PREFIX}${receipt.orcaSessionId} (${where}). That doesn't mean the agent has read it yet.`,
    `request ID: ${receipt.requestId}`,
    `Wait for its turn: orca agent wait ${receipt.requestId}${environment}`
  ].join('\n')
}

/** The same `--environment` the command ran with, for the next command it suggests. */
function environmentFlag(client: RuntimeClient): string {
  return client.environmentSelector
    ? ` --environment ${JSON.stringify(client.environmentSelector)}`
    : ''
}

function formatAgentWait(result: AgentWaitResult, environment: string): string {
  const read = result.orcaSessionId
    ? `\`orca agent read ${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}${environment}\``
    : null
  switch (result.status) {
    case 'done':
      return `done: the turn that took the message ended (${result.outcome}${result.turn === 'shared' ? ', shared with another message' : ''}).${result.outcome === 'success' && read ? ` Read the reply with ${read}.` : ''}`
    case 'timed_out':
      return `timed_out: ${result.stage === 'queued' ? 'the message is still queued' : result.stage === 'submitted' ? "the agent hasn't started a turn for it yet" : 'its turn is still running'}${result.blockedOn ? `, waiting for a person to answer a ${result.blockedOn === 'permission' ? 'permission request' : 'question'}` : ''}. Run the same wait again to keep waiting.`
    case 'unproven':
      return `unproven (${result.reason}): Orca can't tell from this host's records whether the message's turn ended.${read ? ` Check with ${read}.` : ''}`
    case 'fenced':
      return `fenced (${result.reason}): the chat's conversation was replaced after it took the message, so Orca can't follow that turn.`
    case 'refused':
      return `refused (${result.reason}): ${result.message ?? 'the agent refused the message before any turn; it was not answered.'}`
  }
}
