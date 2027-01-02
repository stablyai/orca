// Which Feishu/Lark conversations a run may read, by who asked. The same rule as Slack's: the owner's run
// reads wherever the bot is; anyone else's, the conversation it was asked in and groups that person is in.
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { matchesParsedWaking, type LarkActionHost } from './lark-action-context'
import type { ParsedLarkRef } from './lark-action-refs'
import { larkChatHasMember, larkChatIsGroup, type LarkChatClient } from './lark-chat-members'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkListedMessage } from './lark-rest-client'

/** Where Lark says the messages are; `chatId` is '' when it didn't. */
type ReadPlace = Extract<ParsedLarkRef, { kind: 'chat' | 'thread' | 'message' }>

const isInGroup = async (client: LarkChatClient, chatId: string, openId: string) =>
  (await larkChatIsGroup(client, chatId)) && (await larkChatHasMember(client, chatId, openId))

/** Null when the run may read there. */
export async function larkReadRefusal(
  host: LarkActionHost,
  client: LarkChatClient,
  place: ReadPlace,
  { wakingTarget, readIsFor }: LocalActionContext,
  message?: LarkListedMessage
): Promise<Extract<ConnectorActionResponse, { ok: false }> | null> {
  const asker = await readIsFor()
  if (asker.kind === 'owner') {
    return null
  }
  const { appId, chatId } = place
  const waking =
    wakingTarget?.key.source === 'lark'
      ? parseLarkConversationExternalId(wakingTarget.key.externalId)
      : null
  if (
    waking?.appId === appId &&
    matchesParsedWaking(place, waking.containerId, host.stateStore, appId, message)
  ) {
    return null
  }
  const mayBeIn =
    asker.kind === 'person' &&
    asker.source === 'lark' &&
    asker.role === 'member' &&
    asker.workspaceId === appId
  const reads =
    mayBeIn && (chatId ? await isInGroup(client, chatId, asker.userId).catch(() => null) : null)
  if (reads) {
    return null
  }
  return reads === null
    ? {
        ok: false,
        refusal: 'unavailable',
        message:
          "Feishu / Lark couldn't say whether the person asking is in that group; try again in a moment. If it keeps happening, the app needs the im:chat.members:read permission."
      }
    : {
        ok: false,
        refusal: 'not_reachable',
        message:
          "This run answers someone other than the bot's owner: it reads only the thread it was asked in and groups that person is in, never DMs."
      }
}
