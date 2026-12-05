import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import { chatSessionForTabId } from '../tab-reference/copied-tab-reference'
import { structuredAgentSessionIdFromTabId } from '../../shared/agent-session/view/structured-agent-session-tab-id'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import {
  annotateOmittedHostScope,
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import {
  AGENT_CONVERSATION_REFUSAL_CODES,
  AGENT_READ_MAX_LIMIT,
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
      id: resolveAgentId(getRequiredStringFlag(flags, 'id'))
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
    const result = await callAgentMethod<AgentReadResult>(client, 'agent.read', {
      id: resolveAgentId(getRequiredStringFlag(flags, 'id')),
      ...(limit !== undefined ? { limit } : {})
    })
    printResult(result, json, formatAgentRead)
  },
  'agent options': async ({ flags, client, json }) => {
    const shown = await callAgentMethod<AgentShowResult>(client, 'agent.show', {
      id: resolveAgentId(getRequiredStringFlag(flags, 'id'))
    })
    if (shown.result.kind !== 'chat') {
      throw new RuntimeClientError(
        'invalid_argument',
        'agent options applies only to chat sessions, not terminal agents.'
      )
    }
    const activePlace = shown.result.places[0]
    const { currentChatSessionId } = shown.result
    const sessionId =
      currentChatSessionId === undefined
        ? chatSessionIdFromPlace(activePlace)
        : currentChatSessionId
    if (!sessionId) {
      if (currentChatSessionId === undefined) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          "This Orca host needs an open tab to locate this chat's current session. Open the chat or update Orca on that host."
        )
      }
      throw new RuntimeClientError(
        AGENT_CONVERSATION_REFUSAL_CODES.unavailable,
        "Orca can't verify this chat's current session on this host."
      )
    }
    const optionsResponse = await callAgentMethod<AgentSessionOptionsResult>(
      client,
      'agentSession.options',
      { sessionId }
    )
    const agent =
      activePlace?.agent ??
      (await callAgentMethod<AgentReadResult>(client, 'agent.read', {
        id: shown.result.orcaSessionId,
        limit: 1
      })
        .then((res) => res.result.agent)
        .catch(() => null))
    const raw = optionsResponse.result
    const rawFastMode: unknown = raw.current.fastMode
    const current = {
      model: raw.current.model || null,
      effort: raw.current.effort || null,
      fastMode: rawFastMode === true || rawFastMode === 'true',
      ...(raw.current.serviceTier !== undefined ? { serviceTier: raw.current.serviceTier } : {}),
      ...(raw.current.interactionMode !== undefined
        ? { interactionMode: raw.current.interactionMode }
        : {}),
      ...(raw.current.permissionMode !== undefined
        ? { permissionMode: raw.current.permissionMode }
        : {})
    }
    const choices = {
      models: raw.models,
      ...(raw.modelsKnown !== undefined ? { modelsKnown: raw.modelsKnown } : {}),
      ...(raw.listedModelIds !== undefined ? { listedModelIds: raw.listedModelIds } : {}),
      ...(raw.fastModeSupport !== undefined ? { fastModeSupport: raw.fastModeSupport } : {})
    }
    printResult(
      {
        ...optionsResponse,
        result: {
          orcaSessionId: shown.result.orcaSessionId,
          agent,
          current,
          choices
        }
      },
      json,
      formatAgentOptions
    )
  }
}

function chatSessionIdFromPlace(place: AgentConversationRow | undefined): string | null {
  return place
    ? structuredAgentSessionIdFromTabId(parsePaneKey(place.paneKey)?.tabId ?? place.paneKey)
    : null
}

function resolveAgentId(id: string): string {
  return chatSessionForTabId(id) ?? id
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

type AgentOptionsCommandResult = {
  orcaSessionId: string
  agent: string | null
  current: {
    model: string | null
    effort: string | null
    fastMode: boolean
    serviceTier?: string
    interactionMode?: 'default' | 'plan'
    permissionMode?: string
  }
  choices: Pick<
    AgentSessionOptionsResult,
    'models' | 'modelsKnown' | 'listedModelIds' | 'fastModeSupport'
  >
}

function formatAgentOptions(result: AgentOptionsCommandResult): string {
  const { current, choices } = result
  const lines = [
    `id: ${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}`,
    ...(result.agent ? [`agent: ${result.agent}`] : []),
    `model: ${current.model ?? 'default'}`,
    `effort: ${current.effort ?? 'none'}`,
    `fastMode: ${current.fastMode ? 'on' : 'off'}`
  ]
  if (choices.models.length > 0) {
    lines.push(`models: ${choices.models.map((m) => m.id).join(', ')}`)
  }
  return lines.join('\n')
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
