import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type {
  AgentSessionArchiveResult,
  AgentSessionSidebarChatRow,
  AgentSessionSidebarListResult,
  AgentSessionUnarchiveResult
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-sidebar-params'
import type { CommandHandler } from '../dispatch/dispatch'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import {
  annotateOmittedHostScope,
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'

function normalizeSessionId(rawSessionId: string): string {
  // Accept copied chat tab IDs and the `orca_session_id:` address `orca agent list` prints.
  const reference = normalizeAgentReference(rawSessionId)
  return parseOrcaSessionAddress(reference) ?? reference
}

export const CHAT_HANDLERS: Record<string, CommandHandler> = {
  'chat list': async ({ flags, client, cwd, json }) => {
    const selector = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const worktreeId = selector
      ? (
          await client.call('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree.id
      : undefined
    const includeArchived = flags.get('include-archived') === true
    const result = await client
      .call('agentSession.list', {
        ...(worktreeId ? { worktreeId } : {}),
        ...(includeArchived ? { includeArchived: true } : {})
      })
      .catch((error: unknown) => {
        throw explainSidebarChatRefusal(error, 'list')
      })
    await annotateOmittedHostScope(result.result, client.environmentSelector)
    printResult(result, json, formatSidebarChatList)
  },
  'chat archive': async ({ flags, client, json }) => {
    const sessionId = normalizeSessionId(getRequiredStringFlag(flags, 'session'))
    const result = await client
      .call('agentSession.archive', { sessionId })
      .catch((error: unknown) => {
        throw explainSidebarChatRefusal(error, 'archive', sessionId)
      })
    printResult(result, json, formatArchiveResult)
  },
  'chat unarchive': async ({ flags, client, json }) => {
    const sessionId = normalizeSessionId(getRequiredStringFlag(flags, 'session'))
    const result = await client
      .call('agentSession.unarchive', { sessionId })
      .catch((error: unknown) => {
        throw explainSidebarChatRefusal(error, 'unarchive', sessionId)
      })
    printResult(result, json, formatUnarchiveResult)
  },
  'chat rename': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    // An empty --session must not fall back to this chat; the injected id is local-only.
    const rawSessionId =
      getPresentNonBlankStringFlag(flags, 'session') ??
      (client.isRemote ? undefined : readInjectedAgentSessionId())
    if (!rawSessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        client.isRemote
          ? 'Missing required --session: on a paired host, name the chat by its session id.'
          : 'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
      )
    }
    const sessionId = normalizeSessionId(rawSessionId)
    const result = await client
      .call('agentSession.rename', { sessionId, name })
      .catch((error: unknown) => {
        throw explainRenameRefusal(error, sessionId)
      })
    if (!result.result.applied) {
      throw new RuntimeClientError('invalid_argument', 'Not renamed: the name has no visible text.')
    }
    printResult(result, json, (value) => `Renamed chat to "${value.name}".`)
  }
}

function formatChatRow(row: AgentSessionSidebarChatRow): string {
  const location =
    row.repo && row.workspace ? `${row.repo} › ${row.workspace}` : (row.workspace ?? row.worktreeId)
  const badges = [
    row.openTab ? 'open' : 'closed',
    ...(row.archived ? ['archived'] : []),
    ...(row.ephemeral ? ['ephemeral'] : []),
    ...(row.launchedByAgent ? ['agent-launched'] : [])
  ]
  return [
    `${location} · ${row.provider} · ${badges.join(', ')}`,
    `  id: ${ORCA_SESSION_ADDRESS_PREFIX}${row.sessionId}`,
    `  title: ${row.title}`,
    ...(row.parentSessionId
      ? [`  parent: ${ORCA_SESSION_ADDRESS_PREFIX}${row.parentSessionId}`]
      : [])
  ].join('\n')
}

function formatSidebarChatList(
  result: WithAnnotatedHostScope<AgentSessionSidebarListResult>
): string {
  const lines = [
    result.chats.length === 0 ? 'No sidebar chats.' : result.chats.map(formatChatRow).join('\n\n')
  ]
  if (result.hostScope && result.hostScope.omittedHostIds.length > 0) {
    lines.push('', formatListingHostScope(result.hostScope))
  }
  return lines.join('\n')
}

function formatArchiveResult(value: AgentSessionArchiveResult): string {
  if (value.alreadyArchived) {
    return `Chat ${value.sessionId} is already archived.`
  }
  return value.closed
    ? `Archived chat ${value.sessionId} (tab closed).`
    : `Archived chat ${value.sessionId}.`
}

function formatUnarchiveResult(value: AgentSessionUnarchiveResult): string {
  if (value.alreadyUnarchived) {
    return `Chat ${value.sessionId} is already active in the sidebar.`
  }
  return `Unarchived chat ${value.sessionId}.`
}

function explainSidebarChatRefusal(
  error: unknown,
  action: 'list' | 'archive' | 'unarchive',
  sessionId?: string
): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  if (error.message === 'agent_session_identity_required' && sessionId) {
    return new RuntimeClientError(
      'agent_session_identity_required',
      `No chat with session id ${sessionId} on this host.`
    )
  }
  if (error.message === 'thread_running' && sessionId) {
    return new RuntimeClientError(
      'thread_running',
      `Chat ${sessionId} is currently running. Stop it or wait for it to finish before archiving.`
    )
  }
  if (error.message === 'thread_close_failed' && sessionId) {
    return new RuntimeClientError(
      'thread_close_failed',
      `Could not close the open tab for chat ${sessionId}.`
    )
  }
  if (
    error.message === 'structured_agent_session_unsupported' ||
    isMethodMissing(error, HOSTS_BEFORE.v1_4_328)
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host cannot ${action} sidebar chats from the CLI. Update Orca on that host, or check that it has chats turned on.`
    )
  }
  return error
}

// The host answers with bare wire codes; say what they mean for this command.
function explainRenameRefusal(error: unknown, sessionId: string): unknown {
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
    isMethodMissing(error, HOSTS_BEFORE.v1_4_241)
  ) {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot rename chats from the CLI. Update Orca on that host, or check that it has chats turned on.'
    )
  }
  return error
}
