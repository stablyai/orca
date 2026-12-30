type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  parts: {
    bots: {
      getConnectorCloud?: () => ReplyDrainer
      telegramHost?: ReplyDrainer
      larkHost?: ReplyDrainer
      wecomHost?: ReplyDrainer
      imessageHost?: ReplyDrainer
    }
  }
}

/** Wakes every drainer of the shared reply outbox. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  const { bots } = runtime.parts
  ;[
    bots.getConnectorCloud?.(),
    bots.telegramHost,
    bots.larkHost,
    bots.wecomHost,
    bots.imessageHost
  ].forEach((drainer) => drainer?.repliesFilled())
}
