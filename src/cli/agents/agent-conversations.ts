import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import {
  annotateOmittedHostScope,
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import {
  AGENT_READ_MAX_LIMIT,
  AGENT_WAIT_DEFAULT_MS,
  AGENT_WAIT_MAX_MS,
  type AgentSendResult,
  type AgentWaitResult,
  type AgentConversationRow,
  type AgentListResult,
  type AgentReadEntry,
  type AgentReadResult,
  type AgentReadTool,
  type AgentShowResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { AGENT_STATUS_STATES } from '../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../shared/agent-session/identity/orca-session-address-prefix'
import {
  AGENT_SESSION_UNATTACHED_REFUSAL_CODE,
  isUnattachedAgentSessionReadRefusal
} from '../../shared/agent-session/failures/structured-agent-session-read-refusal'

export const AGENT_CONVERSATION_HANDLERS: Record<string, CommandHandler> = {
  'agent list': async ({ flags, client, cwd, json }) => {
    const state = getOptionalStringFlag(flags, 'state')
    if (state !== undefined && !AGENT_STATUS_STATES.some((known) => known === state)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--state must be one of: ${AGENT_STATUS_STATES.join(', ')}.`
      )
    }
    const selector = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const worktreeId = selector
      ? (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree.id
      : undefined
    const result = await callAgentMethod<WithAnnotatedHostScope<AgentListResult>>(
      client,
      'agent.list',
      { ...(worktreeId ? { worktreeId } : {}), ...(state ? { state } : {}) }
    )
    await annotateOmittedHostScope(result.result)
    printResult(result, json, formatAgentList)
  },
  'agent show': async ({ flags, client, json }) => {
    const result = await callAgentMethod<AgentShowResult>(client, 'agent.show', {
      id: getRequiredStringFlag(flags, 'id')
    })
    printResult(result, json, formatAgentShow)
  },
  'agent read': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined && limit > AGENT_READ_MAX_LIMIT) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--limit can be at most ${AGENT_READ_MAX_LIMIT}.`
      )
    }
    const result = await callAgentMethod<AgentReadResult>(client, 'agent.read', {
      id: getRequiredStringFlag(flags, 'id'),
      ...(limit !== undefined ? { limit } : {})
    })
    printResult(result, json, formatAgentRead)
  },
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

async function callAgentMethod<TResult>(client: RuntimeClient, method: string, params: unknown) {
  return client.call<TResult>(method, params).catch((error: unknown) => {
    if (!(error instanceof RuntimeClientError)) {
      throw error
    }
    if (error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host has no agent commands yet. Update Orca on that host to use agent commands.'
      )
    }
    // Chat reads answer with bare wire codes; say what they mean.
    if ([error.code, error.message].includes('structured_agent_session_unsupported')) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        "This Orca host can't read that chat from the CLI. Update Orca on that host, or check that it has chats turned on."
      )
    }
    if (isUnattachedAgentSessionReadRefusal(error)) {
      throw new RuntimeClientError(
        AGENT_SESSION_UNATTACHED_REFUSAL_CODE,
        'That chat is opening or closing right now. Try again in a moment.'
      )
    }
    throw error
  })
}

function address(row: { orcaSessionId: string | null }): string {
  return row.orcaSessionId
    ? `${ORCA_SESSION_ADDRESS_PREFIX}${row.orcaSessionId}`
    : 'none yet (Orca names a terminal agent after its first report)'
}

function formatAgentRow(row: AgentConversationRow): string {
  return [
    `${row.repo ? `${row.repo} › ` : ''}${row.workspace} · ${row.agent ?? 'agent'} ${row.kind} · ${row.state}`,
    `  id: ${address(row)}`,
    ...(row.title ? [`  title: ${row.title}`] : []),
    ...(row.lastAssistantMessage
      ? [`  last reply: ${row.lastAssistantMessage.replace(/\s+/g, ' ').slice(0, 200)}`]
      : [])
  ].join('\n')
}

function formatAgentList(result: WithAnnotatedHostScope<AgentListResult>): string {
  const scope = result.hostScope
  const lines = [
    result.agents.length === 0 ? 'No open agents.' : result.agents.map(formatAgentRow).join('\n\n')
  ]
  if (result.truncated) {
    lines.push(
      '',
      'This list is incomplete: this host has too many workspaces to check them all. Narrow it with `--worktree <selector>`.'
    )
  }
  // Agents on hosts this one does not list are reached by running there or with --environment.
  if (!scope || scope.omittedHostIds.length > 0) {
    lines.push('', formatListingHostScope(scope))
  }
  return lines.join('\n')
}

function formatAgentShow(result: AgentShowResult): string {
  const id = `${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}`
  if (result.places.length === 0) {
    return `Agent ${id} (${result.kind}) isn't open in any workspace right now.`
  }
  return result.places.map(formatAgentRow).join('\n\n')
}

function formatTool(tool: AgentReadTool): string {
  return `[tool ${tool.name}${tool.state ? `: ${tool.state}` : ''}]`
}

function formatAgentRead(result: AgentReadResult): string {
  const lines = result.entries.map((entry) =>
    entry.shortened
      ? `${formatEntry(entry)}\n[shortened to fit; open it in Orca to see it whole]`
      : formatEntry(entry)
  )
  if (result.limited) {
    lines.push('[Some conversation content was omitted or shortened; open it in Orca to see more.]')
  } else if (lines.length === 0) {
    lines.push('Nothing new.')
  }
  if (result.state) {
    lines.unshift(`state: ${result.state}`)
  }
  return lines.join('\n')
}

function formatEntry(entry: AgentReadEntry): string {
  if (entry.kind === 'message') {
    return [
      ...(entry.text ? [`${entry.role}: ${entry.text}`] : []),
      ...(entry.tools ?? []).map((tool) => formatTool(tool))
    ].join('\n')
  }
  if (entry.kind === 'error') {
    return `[error] ${entry.text}`
  }
  if (entry.kind === 'tool') {
    return formatTool(entry)
  }
  return `[${entry.kind}${entry.pending ? ', waiting for an answer' : ''}] ${entry.text}`
}
