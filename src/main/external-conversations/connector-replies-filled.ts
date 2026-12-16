type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  getConnectorCloud?: () => ReplyDrainer
  telegramHost?: ReplyDrainer
  larkHost?: ReplyDrainer
  wechatHost?: ReplyDrainer
}

/** Wakes every drainer of the shared reply outbox; iMessage drains on its own poll. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  ;[
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.wechatHost
  ].forEach((drainer) => drainer?.repliesFilled())
}
