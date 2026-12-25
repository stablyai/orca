import { hasQueuedRecoverableSubmission } from '../../bots/bot-finished-chat-eligibility'
import { HOST_STATE_PERSON } from '../../bots/team-share/teammate-rules'
import { readSavedUsageLimitSweepCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { structuredSessionOwnedMailboxes } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { StructuredWorkspaceUnavailable } from '../../runtime/session-tabs/chat/structured-workspace-authority'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import { pluginChatUnavailable, pluginOwnedChat, type PluginOwnedChat } from './plugin-owned-chat'

let latestOpen = 0

/** Mail from other agents waits while a chat is closed, and starts its agent once it has a tab. */
function hasWaitingMail(runtime: OrcaRuntimeService, sessionId: string): boolean {
  try {
    const db = runtime.getExistingOrchestrationDb()
    return (
      db !== null &&
      structuredSessionOwnedMailboxes(sessionId, db).some(
        (mailbox) =>
          db.getUndeliveredUnreadMessages(mailbox).length > 0 || db.hasStructuredMailSend(mailbox)
      )
    )
  } catch {
    return true
  }
}

/** Whether an open chat would start its agent with nobody asking: a waiting message is sent once the
 *  chat loads, and a usage-limit stop continues by itself once the chat has a tab again. */
async function openingStartsAgent(
  { host, sessionId }: PluginOwnedChat,
  closed: boolean
): Promise<boolean> {
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return true
  }
  if (!closed) {
    return false
  }
  try {
    // The sweep that continues chats reads this one; it also sees continues that failed signed out.
    return (await readSavedUsageLimitSweepCut(host.deps.journalDatabase, sessionId)) !== null
  } catch {
    return true
  }
}

/** Shows the chat in the owner's window, reopening its tab if it was closed. */
export async function openChatForPlugin(
  runtime: OrcaRuntimeService,
  chatId: string,
  scope: PluginHostCallScope
): Promise<boolean> {
  await runtime.ensureStructuredAgentSessionHost()
  const chat = pluginOwnedChat(runtime, chatId)
  if (!chat) {
    throw pluginChatUnavailable()
  }
  const { store, sessionId, record } = chat
  const isClosed = (): boolean => sessionTabPlaceCheck(store)(sessionId) === 'closed'
  const wasClosed = isClosed()
  const startsAgent = new PluginHostCallError(
    'conflict',
    'opening this chat could start its agent; open it in Orca instead'
  )
  const { workspaceId } = record.location
  const location = JSON.stringify(record.location)
  let workspace: Awaited<
    ReturnType<OrcaRuntimeService['prepareStructuredAgentSessionRevealWorkspace']>
  >
  try {
    workspace = await runtime.prepareStructuredAgentSessionRevealWorkspace(record.location)
  } catch (error) {
    throw error instanceof StructuredWorkspaceUnavailable ? pluginChatUnavailable() : error
  }
  const current = (): boolean => {
    const now = pluginOwnedChat(runtime, chatId)
    return (
      workspace.current() &&
      now?.sessionId === sessionId &&
      now.record.provider === record.provider &&
      JSON.stringify(now.record.location) === location
    )
  }
  const check = (): void => {
    scope.signal?.throwIfAborted()
    scope.assertActive()
    if (!current()) {
      throw pluginChatUnavailable()
    }
    // Closed since the call began: what could start its agent then was not looked for.
    if (isClosed() && (!wasClosed || hasWaitingMail(runtime, sessionId))) {
      throw startsAgent
    }
  }
  let saving: Promise<void> = Promise.resolve()
  try {
    if (await openingStartsAgent(chat, wasClosed)) {
      throw startsAgent
    }
    check()
    const turn = ++latestOpen
    await runtime.publishStructuredAgentSessionTab({
      person: HOST_STATE_PERSON,
      workspaceAuthority: {
        check,
        current,
        committed: () => {},
        saving: (work) => {
          saving = work
        }
      },
      workspaceId,
      sessionId,
      agent: record.provider,
      // The window is asked below; activating here would move phones too.
      activate: false
    })
    check()
    // Publishing only logs a tab that could not be saved.
    if (isClosed()) {
      throw new PluginHostCallError('action_failed', 'the chat could not be reopened')
    }
    return turn === latestOpen && runtime.showChatWithoutRaisingWindow(workspaceId, sessionId)
  } finally {
    void saving.catch(() => undefined).finally(() => workspace.release())
  }
}
