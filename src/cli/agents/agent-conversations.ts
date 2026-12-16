import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams, RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { agentReadClosingLine, agentReadConnectionArgs } from './agent-read-continuation'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import {
  annotateOmittedHostScope,
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import {
  AGENT_READ_MAX_LIMIT,
  type AgentConversationRow,
  type AgentListResult,
  type AgentReadEntry,
  type AgentReadResult,
  type AgentReadTool,
  type AgentShowResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import { AGENT_STATUS_STATES } from '#shared/agent-status/contracts/agent-status-types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import {
  AGENT_SESSION_UNATTACHED_REFUSAL_CODE,
  isUnattachedAgentSessionReadRefusal
} from '#shared/agent-session/failures/structured-agent-session-read-refusal'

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
          await client.call('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree.id
      : undefined
    const result = await callAgentMethod(client, 'agent.list', {
      ...(worktreeId ? { worktreeId } : {}),
      ...(state ? { state } : {})
    })
    await annotateOmittedHostScope(result.result, client.environmentSelector)
    printResult(result, json, formatAgentList)
  },
  'agent show': async ({ flags, client, json }) => {
    const result = await callAgentMethod(client, 'agent.show', {
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id'))
    })
    printResult(result, json, formatAgentShow)
  },
  'agent read': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerValueFlag(flags, 'limit')
    if (limit !== undefined && limit > AGENT_READ_MAX_LIMIT) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--limit can be at most ${AGENT_READ_MAX_LIMIT}.`
      )
    }
    // An empty value (an unset variable) must not silently read the newest page instead.
    const cursor = getPresentStringFlag(flags, 'cursor')
    // Resolved before the read, so a store failure can't discard a page already read; --json
    // prints no continuation command, so it never needs the saved servers.
    const connection = json ? [] : await agentReadConnectionArgs(flags).catch(() => null)
    const result = await callAgentMethod(client, 'agent.read', {
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id')),
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {})
    })
    // An older host ignores the cursor and would answer with the newest page.
    if (cursor !== undefined && result.result.nextCursor === undefined) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on that host to page agent reads.'
      )
    }
    printResult(result, json, (read) =>
      formatAgentRead(read, { limit, connection, cursorRead: cursor !== undefined })
    )
  }
}

async function callAgentMethod<Method extends TypedReplyMethod>(
  client: RuntimeClient,
  method: Method,
  params: Method extends 'agent.list'
    ? RpcSendParamsExcept<'agent.list', 'state'>
    : RpcSendParams<Method>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
async function callAgentMethod(
  client: RuntimeClient,
  method: string,
  params: unknown
): Promise<RuntimeRpcSuccess<unknown>> {
  return client.call<unknown>(method, params).catch((error: unknown) => {
    if (!(error instanceof RuntimeClientError)) {
      throw error
    }
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_262)) {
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
      ? [
          `  last reply: ${sliceAtCodeUnitLimit(row.lastAssistantMessage.replace(/\s+/g, ' '), 200)}`
        ]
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

function formatAgentRead(
  result: AgentReadResult,
  call: { limit: number | undefined; connection: readonly string[] | null; cursorRead: boolean }
): string {
  // Every line break (Unicode ones too) indents and controls are escaped, so a line starting with
  // `Older:` is only ever Orca's own, on screen and to line-splitting readers.
  const lines = result.entries.map((entry) =>
    escapeTerminalControlCharacters(
      (entry.shortened
        ? `${formatEntry(entry)}\n[shortened: this entry was too large to show whole; the rest is missing]`
        : formatEntry(entry)
      ).replace(/\r\n|[\r\u2028\u2029\u0085]/g, '\n')
    ).replaceAll('\n', '\n  ')
  )
  const { nextCursor } = result
  if (nextCursor === undefined) {
    // A host that can't page: its `limited` is the only sign that older entries exist.
    if (result.limited) {
      lines.push(
        '[Some conversation content was omitted or shortened; open it in Orca to see more.]'
      )
    } else if (lines.length === 0) {
      lines.push('Nothing new.')
    }
  } else {
    if (lines.length === 0) {
      lines.push(call.cursorRead || nextCursor ? 'No entries in this part.' : 'Nothing new.')
    }
    const closing = agentReadClosingLine(result, call)
    if (closing) {
      lines.push(closing)
    }
  }
  // Only a known state is printed: a host's text never reaches a line of its own.
  if (AGENT_STATUS_STATES.some((known) => known === result.state)) {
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
