import { hasQueuedRecoverableSubmission } from '../../bots/bot-finished-chat-eligibility'
import { HOST_STATE_PERSON } from '../../bots/team-share/teammate-rules'
import { readSavedUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { StructuredWorkspaceUnavailable } from '../../runtime/session-tabs/chat/structured-workspace-authority'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import { pluginChatUnavailable, pluginOwnedChat, type PluginOwnedChat } from './plugin-owned-chat'

let latestOpen = 0

/** Whether an open chat would start its agent with nobody asking: a waiting message is sent once the
 *  chat loads, and a usage-limit stop continues by itself once the chat has a tab again. */
async function openingStartsAgent({ host, store, sessionId }: PluginOwnedChat): Promise<boolean> {
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return true
  }
  if (sessionTabPlaceCheck(store)(sessionId) !== 'closed') {
    return false
  }
  try {
    return (await readSavedUsageLimitCut(host.deps.journalDatabase, sessionId)) !== null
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
  const turn = ++latestOpen
  await runtime.ensureStructuredAgentSessionHost()
  const chat = pluginOwnedChat(runtime, chatId)
  if (!chat) {
    throw pluginChatUnavailable()
  }
  if (await openingStartsAgent(chat)) {
    throw new PluginHostCallError(
      'conflict',
      'opening this chat could start its agent; open it in Orca instead'
    )
  }
  const { sessionId, record } = chat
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
  }
  let saving: Promise<void> = Promise.resolve()
  try {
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
    return turn === latestOpen && runtime.showChatWithoutRaisingWindow(workspaceId, sessionId)
  } finally {
    void saving.catch(() => undefined).finally(() => workspace.release())
  }
}
