import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  AGENT_WAIT_REPLY_MAX_BYTES,
  type AgentWaitReply,
  type AgentSendResult,
  type AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'

/** `orca agent send` and `orca agent wait`: one message into a chat, then the end of its turn. */
export const AGENT_SEND_WAIT_HANDLERS: Record<string, CommandHandler> = {
  'agent send': async ({ flags, client, json }) => {
    const retryRequest = readRetryRequestFlag(flags)
    const params = {
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id')),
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
    printResult(response, json, (accepted) =>
      formatAgentSend(accepted, flags, client, params.now === true)
    )
  },
  'agent wait': async ({ flags, client, json }) => {
    const seconds = getOptionalPositiveIntegerValueFlag(flags, 'timeout')
    if (seconds !== undefined && seconds * 1000 > AGENT_WAIT_MAX_MS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout can be at most ${AGENT_WAIT_MAX_MS / 1000} seconds.`
      )
    }
    const timeoutMs = seconds === undefined ? AGENT_WAIT_DEFAULT_MS : seconds * 1000
    const requestId = getRequiredStringFlag(flags, 'request-id')
    const reply = flags.get('reply') === true
    const response = await client
      .call<AgentWaitResult>(
        'agent.wait',
        { requestId, timeoutMs, ...(reply ? { reply: true } : {}) },
        { timeoutMs: timeoutMs + AGENT_WAIT_CLIENT_GRACE_MS }
      )
      .catch((error: unknown) => {
        throw agentMethodMissing(error, client, 'wait', '')
      })
    const result = response.result
    if (reply && result.requestId !== requestId) {
      throw new RuntimeClientError('invalid_runtime_response', 'Orca answered a different request.')
    }
    if (
      reply &&
      result.status === 'done' &&
      result.turn === 'own' &&
      result.outcome === 'success'
    ) {
      // Older hosts ignore unknown wait options. Never substitute the chat's latest message.
      if (!('reply' in result)) {
        result.reply = { unavailable: 'unsupported_host' }
      } else if (!validWaitReply(result.reply)) {
        throw new RuntimeClientError('invalid_runtime_response', 'Invalid reply for this turn.')
      }
    } else if ('reply' in result) {
      throw new RuntimeClientError('invalid_runtime_response', 'Unexpected reply for this turn.')
    }
    printResult(response, json, (value) =>
      formatAgentWait(value, environmentFlag(flags, client), pairingCodeNote(flags), reply)
    )
    process.exitCode =
      response.result.status === 'done' ? 0 : response.result.status === 'timed_out' ? 2 : 1
  }
}

function validWaitReply(value: unknown): value is AgentWaitReply {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) {
    return false
  }
  if ('text' in value) {
    return (
      typeof value.text === 'string' &&
      value.text.trim().length > 0 &&
      Buffer.byteLength(JSON.stringify(value.text)) <= AGENT_WAIT_REPLY_MAX_BYTES
    )
  }
  return (
    'unavailable' in value &&
    typeof value.unavailable === 'string' &&
    ['no_text', 'incomplete', 'too_large', 'unsupported_host'].includes(value.unavailable)
  )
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

function formatAgentSend(
  result: AgentSendResult,
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  now: boolean
): string {
  if (result.status !== 'accepted') {
    return ''
  }
  const { receipt } = result
  const where =
    receipt.delivery === 'admitted_queued'
      ? now
        ? 'queued to steer its current turn'
        : 'queued behind its current turn'
      : 'handed to the agent'
  const environment = environmentFlag(flags, client)
  const pairingNote = pairingCodeNote(flags)
  return [
    `Accepted by ${ORCA_SESSION_ADDRESS_PREFIX}${receipt.orcaSessionId} (${where}). That doesn't mean the agent has read it yet.`,
    `request ID: ${receipt.requestId}`,
    `Wait for its turn: orca agent wait ${receipt.requestId}${environment}${pairingNote}`
  ].join('\n')
}

/** The same `--environment` the command ran with, for the next command it suggests (never prints a pairing secret). */
function environmentFlag(flags: Map<string, string | boolean>, client: RuntimeClient): string {
  const env = flags.get('environment')
  if (typeof env === 'string' && env.length > 0) {
    return ` --environment ${JSON.stringify(env)}`
  }
  if (typeof flags.get('pairing-code') === 'string') {
    return ''
  }
  return client.environmentSelector
    ? ` --environment ${JSON.stringify(client.environmentSelector)}`
    : ''
}

function pairingCodeNote(flags: Map<string, string | boolean>): string {
  const env = flags.get('environment')
  return !(typeof env === 'string' && env.length > 0) &&
    typeof flags.get('pairing-code') === 'string'
    ? ' (pass the same --pairing-code)'
    : ''
}

function formatAgentWait(
  result: AgentWaitResult,
  environment: string,
  pairingNote = '',
  reply = false
): string {
  const read =
    !reply && result.orcaSessionId
      ? `\`orca agent read ${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}${environment}\`${pairingNote}`
      : null
  switch (result.status) {
    case 'done':
      if (reply && result.reply) {
        return 'text' in result.reply
          ? `done (success)\n${escapeTerminalControlCharacters(result.reply.text)}`
          : `done (success), reply unavailable (${result.reply.unavailable})`
      }
      return `done: the turn that took the message ended (${result.outcome}${result.turn === 'shared' ? ', shared with another message' : ''}).${result.outcome === 'success' && read ? ` Read the reply with ${read}.` : ''}`
    case 'timed_out':
      return `timed_out: ${result.stage === 'queued' ? 'the message is still queued' : result.stage === 'submitted' ? "the agent hasn't started a turn for it yet" : 'its turn is still running'}${result.blockedOn ? `, waiting for a person to answer a ${result.blockedOn === 'permission' ? 'permission request' : 'question'}` : ''}. Run the same wait again to keep waiting.`
    case 'unproven':
      if (result.reason === 'receipt_unavailable') {
        return `unproven (${result.reason}): Orca found no \`agent send\` receipt for ${result.requestId} on this host. Pass the request ID printed by \`orca agent send\` (not an agent's session ID), and the same \`--environment\` if it ran on another host.`
      }
      return `unproven (${result.reason}): Orca can't tell from this host's records whether the message's turn ended.${read ? ` Check with ${read}.` : ''}`
    case 'fenced':
      return `fenced (${result.reason}): the chat's conversation was replaced after it took the message, so Orca can't follow that turn.`
    case 'refused':
      return `refused (${result.reason}): ${result.message ?? 'the agent refused the message before any turn; it was not answered.'}`
  }
}
