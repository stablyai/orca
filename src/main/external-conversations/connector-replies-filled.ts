type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  getConnectorCloud?: () => ReplyDrainer
  telegramHost?: ReplyDrainer
  larkHost?: ReplyDrainer
  wecomHost?: ReplyDrainer
  imessageHost?: ReplyDrainer
}

/** Wakes every drainer of the shared reply outbox. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  ;[
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.wecomHost,
    runtime.imessageHost
  ].forEach((drainer) => drainer?.repliesFilled())
}
