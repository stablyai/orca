// A tab for one of a bot's chats in its home, shown without taking focus.
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Publishes `sessionId`'s tab in the bot's home, without focus unless `activate`; publishing records it
 *  visible, so it lists under the bot and comes back after a restart. A chat that is no one's tab (a
 *  removed teammate's) is not shown. */
export async function showBotSessionTab(
  runtime: Pick<OrcaRuntimeService, 'publishStructuredAgentSessionTab' | 'chatTabPersonOf'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string,
  { activate = false }: { activate?: boolean } = {}
): Promise<void> {
  // The agent shows its own chat: the tab is for whom the chat was created.
  const chatPerson = runtime.chatTabPersonOf(sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  return runtime.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    sessionId,
    agent: bot.agent,
    activate
  })
}
