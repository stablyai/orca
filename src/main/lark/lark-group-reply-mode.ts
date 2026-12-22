import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRouterDeps } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export function handleGroupReplyMode(
  deps: LarkRouterDeps,
  app: LarkAppCredential,
  event: LarkInboundMessageEvent,
  text: string,
  isOwner: boolean
): Promise<boolean | void> {
  if (!isOwner || event.senderOpenId !== app.ownerOpenId) {
    return deps.sendNotice(app, event, 'Only the bot owner can set the group reply mode.')
  }
  const mode = text.slice('/replymode'.length).trim()
  if (mode !== 'quote' && mode !== 'thread') {
    return deps.sendNotice(app, event, 'Use /replymode quote or /replymode thread.')
  }
  deps.stateStore.setGroupReplyMode(app.appId, event.chatId, mode)
  return deps.sendNotice(
    app,
    event,
    mode === 'thread'
      ? 'New group mentions will open threads.'
      : 'New mentions in regular groups will get quoted replies.'
  )
}
