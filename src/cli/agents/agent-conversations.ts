import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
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
    await annotateOmittedHostScope(result.result, client.environmentSelector)
    printResult(result, json, formatAgentList)
  },
  'agent show': async ({ flags, client, json }) => {
    const result = await callAgentMethod<AgentShowResult>(client, 'agent.show', {
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id'))
    })
    printResult(result, json, formatAgentShow)
  },
  'agent focus': async ({ flags, client, json }) => {
    const id = normalizeAgentReference(getRequiredStringFlag(flags, 'id'))
    const shown = await callAgentMethod<AgentShowResult>(client, 'agent.show', { id })
    const { kind, orcaSessionId, places } = shown.result
    if (kind === 'chat') {
      // Reveal reopens a closed chat tab too; `focused` says whether a host window actually
      // switched to it — an explicit focus request moves it on any caller, pairing included.
      const revealed = await callAgentMethod<AgentFocusChatReveal>(client, 'agentSession.reveal', {
        sessionId: orcaSessionId,
        focus: true
      })
      if (revealed.result.ok === false) {
        throw new RuntimeClientError('agent_not_focusable', revealed.result.refusal.message)
      }
      printResult(
        {
          ...revealed,
          result: {
            id: address({ orcaSessionId }),
            kind,
            focused: revealed.result.focused ?? true
          }
        },
        json,
        formatAgentFocus
      )
      return
    }
    const place = places[0]
    if (!place) {
      throw new RuntimeClientError(
        'agent_not_open',
        'That terminal agent is not open in any pane, so there is nothing to bring forward.'
      )
    }
    // Resolve the pane by its stable key instead of scanning the capped terminal list, so a live
    // pane is never misread as asleep just because it sits past the listing limit. Focus then read
    // back whether the host window actually navigated to it (a headless host says no).
    let resolved: RuntimeRpcSuccess<{ focus: { navigated: boolean } }> | null = null
    try {
      const pane = await client.call<{ terminal: { handle: string } }>('terminal.resolvePane', {
        paneKey: place.paneKey,
        worktreeId: place.worktreeId
      })
      resolved = await client.call<{ focus: { navigated: boolean } }>('terminal.focus', {
        terminal: pane.result.terminal.handle,
        navigation: 'host'
      })
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error)
      const notAlive = message.includes('terminal_not_found') || message.includes('terminal_exited')
      if (!notAlive) {
        throw error
      }
      throw new RuntimeClientError(
        'agent_not_open',
        'That terminal agent is asleep, so it has no live terminal to bring forward. Reopen its workspace first.'
      )
    }
    printResult(
      {
        ...resolved,
        result: { id: address({ orcaSessionId }), kind, focused: resolved.result.focus.navigated }
      },
      json,
      formatAgentFocus
    )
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
      id: normalizeAgentReference(getRequiredStringFlag(flags, 'id')),
      ...(limit !== undefined ? { limit } : {})
    })
    printResult(result, json, formatAgentRead)
  }
}

type AgentFocusChatReveal =
  | { ok: true; sessionId: string; workspaceId: string; focused?: boolean }
  | { ok: false; refusal: { code: string; message: string } }

function formatAgentFocus(result: { id: string; kind: string; focused?: boolean }): string {
  if (result.focused === false) {
    return `Brought the ${result.kind} ${result.id} to the front where it could; the Orca window was not switched to it.`
  }
  return `Asked Orca to bring the ${result.kind} ${result.id} to the front.`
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
