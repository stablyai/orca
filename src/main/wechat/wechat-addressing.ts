// How a WeChat conversation is named in the shared journal: the account a reply goes out under
// and the externalId that keeps one bot's chats apart.
export function wechatReplyAccount(wechatBotId: string): string {
  return `wechat:${wechatBotId}`
}

export function wechatConversationExternalId(wechatBotId: string, peerUserId: string): string {
  return `wechat:${wechatBotId}:${peerUserId}`
}
