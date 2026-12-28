type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  getConnectorCloud?: () => ReplyDrainer
  telegramHost?: ReplyDrainer
  larkHost?: ReplyDrainer
  imessageHost?: ReplyDrainer
  parts?: { bots?: { chatAppHostLifecycle?: ReplyDrainer } }
}

/** Wakes every drainer of the shared reply outbox. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  ;[
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.imessageHost,
    runtime.parts?.bots?.chatAppHostLifecycle
  ].forEach((drainer) => drainer?.repliesFilled())
}
