import { defineHostMutation } from '../../query/host-mutation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { translate } from '../../i18n/mobile-i18n'
import { sessionTerminalRename } from '../../terminal/session/mobile-session-terminal-operations'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import { sessionTabsListRead } from './mobile-session-tab-read-operations'

async function sendTerminalRename(
  client: RpcClient,
  vars: { terminal: string; title: string }
): Promise<void> {
  // The phone renames only when the user asks, so its name also names the tab's agent session.
  const reply = await sessionTerminalRename.request(client, { ...vars, userRename: true })
  if (!reply.ok) {
    throw new Error(reply.error.message)
  }
}

export const terminalRename = defineHostMutation({
  offline: 'draft',
  send: sendTerminalRename,
  // Renaming is idempotent, so a lost reply is settled by sending the same title again.
  confirm: sendTerminalRename
})

export type ChatRenameVars = {
  sessionId: string
  worktreeId: string
  name: string
  expectedName?: string | null
  expectedNameSource?: 'user' | null
  supportsExpectedName: boolean
}

type ChatRenameResult = {
  name: string | null
  applied: boolean
}

export function captureChatRenameBaseline(
  client: RpcClient | null,
  sessionId: string
): Pick<ChatRenameVars, 'expectedName' | 'expectedNameSource'> {
  const statusNote = client
    ? mobileStructuredSessionStatusFeed(client).getNamingSnapshot().get(sessionId)
    : undefined
  if (statusNote === undefined) {
    return {}
  }
  return {
    expectedName: statusNote.conversationName,
    ...('forkedFrom' in statusNote
      ? { expectedNameSource: statusNote.conversationNameSource ?? null }
      : {})
  }
}

function chatRenameChangedElsewhereError(): Error {
  return new Error(
    translate(
      'session.useCloseActions.chatRenameChangedElsewhere',
      'The chat was renamed elsewhere.'
    )
  )
}

function chatRenameNotConfirmedError(): Error {
  return new Error(translate('session.useCloseActions.chatRenameNotConfirmed', 'Try again.'))
}

function sessionTabsListHasChatTitle(result: unknown, sessionId: string, title: string): boolean {
  if (typeof result !== 'object' || result === null || !('tabs' in result)) {
    return false
  }
  const { tabs } = result
  if (!Array.isArray(tabs)) {
    return false
  }
  return tabs.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'type' in entry &&
      entry.type === 'agent-session' &&
      'sessionId' in entry &&
      entry.sessionId === sessionId &&
      'title' in entry &&
      entry.title === title
  )
}

async function sendChatRename(client: RpcClient, vars: ChatRenameVars): Promise<void> {
  await callAgentSession<ChatRenameResult>(client, 'agentSession.rename', {
    sessionId: vars.sessionId,
    name: vars.name
  })
}

async function confirmChatRename(client: RpcClient, vars: ChatRenameVars): Promise<void> {
  if (vars.supportsExpectedName) {
    const hasBaseline = vars.expectedName !== undefined
    const expectedName = hasBaseline ? vars.expectedName : vars.name
    const expectedNameSource = hasBaseline ? vars.expectedNameSource : 'user'
    const result = await callAgentSession<ChatRenameResult>(client, 'agentSession.rename', {
      sessionId: vars.sessionId,
      name: vars.name,
      expectedName,
      ...(expectedNameSource !== undefined ? { expectedNameSource } : {})
    })
    if (!result.applied) {
      throw hasBaseline ? chatRenameChangedElsewhereError() : chatRenameNotConfirmedError()
    }
    return
  }
  // Older hosts reject expectedName on strict rename params; confirm by reading tabs instead of overwriting.
  const reply = await sessionTabsListRead.request(client, { worktree: `id:${vars.worktreeId}` })
  if (reply.ok && sessionTabsListHasChatTitle(reply.result, vars.sessionId, vars.name)) {
    return
  }
  if (!reply.ok) {
    throw new Error(reply.error.message)
  }
  throw chatRenameNotConfirmedError()
}

export const chatRename = defineHostMutation({
  offline: 'draft',
  send: sendChatRename,
  confirm: confirmChatRename
})
