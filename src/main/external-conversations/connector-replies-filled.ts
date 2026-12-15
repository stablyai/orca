// Who hears that an answer was filled: every connector that posts answers from the outbox.
export type ConnectorReplyFilledTargets = {
  getConnectorCloud?: () => { repliesFilled(): void } | null
  telegramHost?: { repliesFilled(): void } | null
  larkHost?: { repliesFilled(): void } | null
  /** The local Weixin host, whose accounts drain their own outbox rows. */
  weixin?: { service: { repliesFilled(): void } | null } | null
}

/** Called after a fill, so a late answer is posted without waiting for another message. */
export function notifyConnectorRepliesFilled(runtime: ConnectorReplyFilledTargets): void {
  const hosts = [
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.weixin?.service
  ]
  for (const host of hosts) {
    // One connector's failure must not leave the ones behind it with a wake they never got.
    try {
      host?.repliesFilled()
    } catch (error) {
      console.warn('[connector] a replies-filled wake failed', error)
    }
  }
}
