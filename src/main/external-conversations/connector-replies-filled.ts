type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  getConnectorCloud?: () => ReplyDrainer
  telegramHost?: ReplyDrainer
  larkHost?: ReplyDrainer
  wechatHost?: ReplyDrainer
  imessageHost?: ReplyDrainer
}

/** Wakes every drainer of the shared reply outbox. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  ;[
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.wechatHost,
    runtime.imessageHost
  ].forEach((drainer) => drainer?.repliesFilled())
}
