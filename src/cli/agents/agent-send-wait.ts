import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { isReplyLost, isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import {
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendResult,
  type AgentUnsendResult,
  type AgentWaitResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'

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
      .call(
        'agent.send',
        params,
        // An explicit retry may only replay its receipt; with none left on the host it sends nothing.
        retryRequest ? { orchestrationRequestId: retryRequest, orchestrationReplayOnly: true } : {}
      )
      .catch((error: unknown) => {
        throw agentSendError(error, client, retryRequest !== undefined)
      })
    const result = response.result
    if (result.status === 'refused') {
      throw new RuntimeClientError(result.code, `${result.message} Nothing was sent.`)
    }
    printResult(response, json, (accepted) =>
      formatAgentSend(accepted, flags, client, params.now === true)
    )
  },
  'agent unsend': async ({ flags, client, json }) => {
    const requestId = getRequiredStringFlag(flags, 'request-id')
    const response = await client
      .call<AgentUnsendResult>('agent.unsend', { requestId })
      .catch((error: unknown) => {
        throw agentMethodMissing(error, client, 'unsend', '')
      })
    printResult(response, json, formatAgentUnsend)
    process.exitCode = response.result.status === 'removed' ? 0 : 1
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
    const response = await client
      .call(
        'agent.wait',
        { requestId: getRequiredStringFlag(flags, 'request-id'), timeoutMs },
        { timeoutMs: timeoutMs + AGENT_WAIT_CLIENT_GRACE_MS }
      )
      .catch((error: unknown) => {
        throw agentMethodMissing(error, client, 'wait', '')
      })
    printResult(response, json, (result) =>
      formatAgentWait(result, environmentFlag(flags, client), pairingCodeNote(flags))
    )
    process.exitCode =
      response.result.status === 'done' ? 0 : response.result.status === 'timed_out' ? 2 : 1
  }
}

// The send may have been admitted before these; any other failure is the host's own answer.
const SEND_OUTCOME_UNKNOWN_CODES = new Set(['runtime_unavailable', 'operation_unknown'])

// Rerunning can get past these; a refused pairing fails the same way again.
const HOST_UNREACHED_CODES = new Set(['runtime_timeout', 'remote_runtime_unavailable'])

// The host answers just after its own deadline; the client waits that much longer.
const AGENT_WAIT_CLIENT_GRACE_MS = 10_000

function hostName(client: RuntimeClient): string {
  return client.environmentSelector ?? 'this computer'
}

/** A host that predates the verb, named so the user knows which Orca to update. */
function agentMethodMissing(
  error: unknown,
  client: RuntimeClient,
  verb: 'send' | 'unsend' | 'wait',
  tail: string
): unknown {
  // An older host also refuses a replay-only retry's contract before looking the method up.
  return error instanceof RuntimeClientError &&
    (isMethodMissing(error, HOSTS_BEFORE.v1_4_287) ||
      error.code === 'orchestration_migration_required')
    ? new RuntimeClientError(
        'incompatible_runtime',
        `This Orca host doesn't have \`orca agent ${verb}\` yet. Update Orca on ${hostName(client)}.${tail}`
      )
    : error
}

function agentSendError(error: unknown, client: RuntimeClient, isReplay: boolean): unknown {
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
  // An unsent replay leaves the first send just as unknown.
  return requestId &&
    (isRequestUnsent(error)
      ? isReplay && HOST_UNREACHED_CODES.has(error.code)
      : SEND_OUTCOME_UNKNOWN_CODES.has(error.code) || isReplyLost(error))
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
        : 'queued'
      : 'handed to the agent'
  const environment = environmentFlag(flags, client)
  const pairingNote = pairingCodeNote(flags)
  return [
    `Accepted by ${ORCA_SESSION_ADDRESS_PREFIX}${receipt.orcaSessionId} (${where}). That doesn't mean the agent has read it yet.`,
    `request ID: ${receipt.requestId}`,
    `Wait for its turn: orca agent wait ${receipt.requestId}${environment}${pairingNote}`,
    ...(receipt.delivery === 'admitted_queued' && !now
      ? [
          `Take it back while it waits: orca agent unsend ${receipt.requestId}${environment}${pairingNote}`
        ]
      : [])
  ].join('\n')
}

function formatAgentUnsend(result: AgentUnsendResult): string {
  switch (result.status) {
    case 'removed':
      return `removed: ${result.requestId} was still waiting and will not be sent.`
    case 'already_started':
      return `already_started: the agent already took up ${result.requestId}; it was not removed.`
    case 'already_finished':
      return `already_finished: the turn for ${result.requestId} already ended; it was not removed.`
    case 'unknown':
      return result.reason === 'receipt_unavailable'
        ? `unknown (receipt_unavailable): Orca found no \`agent send\` receipt for ${result.requestId} from this caller on this host. Pass the request ID printed by \`orca agent send\`, and run it against the same host.`
        : `unknown (${result.reason}): Orca could not remove ${result.requestId}. Check the chat with \`orca agent read\`.`
  }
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

function formatAgentWait(result: AgentWaitResult, environment: string, pairingNote = ''): string {
  const read = result.orcaSessionId
    ? `\`orca agent read ${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}${environment}\`${pairingNote}`
    : null
  switch (result.status) {
    case 'done':
      return `done: the turn that took the message ended (${result.outcome}${result.turn === 'shared' ? ', shared with another message' : ''}).${result.outcome === 'success' && read ? ` Read the reply with ${read}.` : ''}`
    case 'timed_out':
      if (result.stage === 'queued') {
        return 'timed_out: the message is still queued. If the queue is paused, open the chat in Orca and choose Resume when available. Run the same wait again to check progress.'
      }
      return `timed_out: ${result.stage === 'submitted' ? "the agent hasn't started a turn for it yet" : 'its turn is still running'}${result.blockedOn ? `, waiting for a person to answer a ${result.blockedOn === 'permission' ? 'permission request' : 'question'}` : ''}. Run the same wait again to keep waiting.`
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
