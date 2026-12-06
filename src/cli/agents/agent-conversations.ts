import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'
import { chatSessionForTabId } from '../tab-reference/copied-tab-reference'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { readAgentSessionRefusalReference } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { structuredAgentSessionIdFromTabId } from '../../shared/agent-session/view/structured-agent-session-tab-id'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalListResult } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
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
  'agent close': async ({ flags, client, json }) => {
    const shown = await callAgentMethod<AgentShowResult>(client, 'agent.show', {
      id: resolveAgentId(getRequiredStringFlag(flags, 'id'))
    })
    if (shown.result.kind !== 'chat') {
      const handle = await findTerminalHandleForPlaces(client, shown.result.places)
      throw new RuntimeClientError(
        'invalid_argument',
        handle
          ? `agent close applies only to chats. Close this terminal agent with: orca terminal close --terminal ${handle}`
          : 'agent close applies only to chats. Close terminal agents with `orca terminal close --terminal <handle>`.'
      )
    }
    const alreadyClosed = shown.result.places.length === 0
    const sessionId = chatSessionIdFromShow(shown.result)
    if (alreadyClosed) {
      await assertStructuredSessionCloseSupported(client)
    }
    const closeResponse = await callAgentMethod(client, 'agentSession.close', { sessionId }).catch(
      (error: unknown) => {
        if (alreadyClosed && isHostDisabledCloseRefusal(error)) {
          return shown
        }
        throw error
      }
    )
    printResult(
      {
        ...closeResponse,
        result: {
          orcaSessionId: shown.result.orcaSessionId,
          closed: true as const,
          ...(alreadyClosed ? { alreadyClosed: true as const } : {})
        }
      },
      json,
      formatAgentClose
    )
  }
}

function chatSessionIdFromShow(shown: AgentShowResult): string {
  const activePlace = shown.places[0]
  const tabId = activePlace
    ? (parsePaneKey(activePlace.paneKey)?.tabId ?? activePlace.paneKey)
    : null
  return (tabId ? structuredAgentSessionIdFromTabId(tabId) : null) ?? shown.orcaSessionId
}

async function findTerminalHandleForPlaces(
  client: RuntimeClient,
  places: readonly AgentConversationRow[]
): Promise<string | null> {
  if (places.length === 0) {
    return null
  }
  const placePaneKeys = new Set(places.map((place) => place.paneKey))
  const firstWorktreeId = places[0]?.worktreeId
  try {
    const listed = await client.call<RuntimeTerminalListResult>('terminal.list', {
      ...(firstWorktreeId ? { worktree: `id:${firstWorktreeId}` } : {}),
      includeVisualLayouts: false
    })
    const matched = listed.result.terminals.find(
      (terminal) =>
        placePaneKeys.has(`${terminal.tabId}:${terminal.leafId}`) ||
        (terminal.recordedPaneKey !== undefined && placePaneKeys.has(terminal.recordedPaneKey))
    )
    return matched?.handle ?? null
  } catch {
    return null
  }
}

async function assertStructuredSessionCloseSupported(client: RuntimeClient): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot close chats from the CLI. Update Orca on that host.'
    )
  }
}

function isHostDisabledCloseRefusal(error: unknown): boolean {
  if (!(error instanceof RuntimeClientError) || !error.data || typeof error.data !== 'object') {
    return false
  }
  const refusalValue = 'refusal' in error.data ? error.data.refusal : undefined
  const refusal = readAgentSessionRefusalReference(refusalValue)
  return (
    refusal?.code === 'structured_agent_session_unsupported' &&
    refusal.details?.reason === 'hostDisabled'
  )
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
    if ([error.code, error.message].includes('structured_agent_session_unsupported')) {
      const operation = method === 'agentSession.close' ? 'close' : 'read'
      throw new RuntimeClientError(
        'incompatible_runtime',
        `This Orca host can't ${operation} that chat from the CLI. Update Orca on that host, or check that it has chats turned on.`,
        error.data
      )
    }
    if (isUnattachedAgentSessionReadRefusal(error)) {
      throw new RuntimeClientError(
        AGENT_SESSION_UNATTACHED_REFUSAL_CODE,
        'That chat is opening or closing right now. Try again in a moment.',
        error.data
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

type AgentCloseResult = {
  orcaSessionId: string
  closed: true
  alreadyClosed?: true
}

function formatAgentClose(result: AgentCloseResult): string {
  const id = `${ORCA_SESSION_ADDRESS_PREFIX}${result.orcaSessionId}`
  return result.alreadyClosed ? `Chat ${id} was already closed.` : `Closed chat ${id}.`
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
