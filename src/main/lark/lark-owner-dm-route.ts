import type { LarkOwnerDmSelection, LarkOwnerDmSettings } from '#shared/connector-bot-lark-contract'
import type { LinkableChat } from '../external-conversations/external-conversation-chat-delivery'
import type { LarkAppCredential } from './lark-credential-store'
import { larkConversationExternalId } from './lark-message-text'
import { larkOwnerDmContainer } from './lark-owner-dm-key'
import type { LarkRoutedMessage } from './lark-router-types'

export type LarkOwnerDmChats = {
  list(botId: string): LarkOwnerDmSettings['sessions']
  resolve(
    botId: string,
    selection: Exclude<LarkOwnerDmSelection, { mode: 'independent' }>
  ): LinkableChat | null
}

export type LarkOwnerDmRoute = {
  validate: () => boolean
  target?: { externalId: string; chat: LinkableChat }
}

export function resolveLarkOwnerDmRoute(
  routed: LarkRoutedMessage,
  getApp: (requireOwnerMetadata?: boolean) => LarkAppCredential | undefined,
  chats: LarkOwnerDmChats | undefined
): LarkOwnerDmRoute | null {
  const { app, event, bot } = routed
  if (
    routed.isGroup ||
    event.threadId ||
    routed.via ||
    event.senderType !== 'user' ||
    !app.ownerOpenId ||
    event.senderOpenId !== app.ownerOpenId
  ) {
    return null
  }
  const selection = app.ownerDmSelection ?? { mode: 'independent' }
  const requireOwnerMetadata = Boolean(
    app.ownerDmSelection ||
    app.ownerDmRevision ||
    bot.larkApps?.some(
      (entry) => entry.appId === app.appId && entry.region === app.region && entry.ownerOpenId
    )
  )
  const current = () => {
    const live = getApp(requireOwnerMetadata)
    return Boolean(
      live &&
      live.botId === bot.id &&
      live.installationId === app.installationId &&
      live.ownerOpenId === app.ownerOpenId &&
      live.ownerDmBindingId === app.ownerDmBindingId &&
      live.ownerDmRevision === app.ownerDmRevision
    )
  }
  if (selection.mode === 'independent') {
    return { validate: current }
  }
  if (
    !bot.larkApps?.some(
      (entry) =>
        entry.appId === app.appId &&
        entry.region === app.region &&
        entry.ownerOpenId === app.ownerOpenId
    )
  ) {
    throw new Error('owner_dm_pairing_required')
  }
  const chat = chats?.resolve(bot.id, selection)
  if (!current() || !chat || !app.installationId) {
    throw new Error('owner_dm_target_unavailable')
  }
  return {
    target: {
      externalId: larkConversationExternalId(
        app.appId,
        larkOwnerDmContainer({
          pairingId: app.ownerDmBindingId ?? app.installationId,
          installationId: app.installationId,
          ownerOpenId: app.ownerOpenId,
          chatId: event.chatId,
          sessionId: chat.sessionId
        })
      ),
      chat
    },
    validate: () => current() && chats?.resolve(bot.id, selection)?.sessionId === chat.sessionId
  }
}
