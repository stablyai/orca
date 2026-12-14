import { dingTalkHostFor } from '../dingtalk/dingtalk-host-install'

type ReplyDrainer = { repliesFilled(): void } | null | undefined

export type ReplyDrainers = {
  getConnectorCloud?: () => ReplyDrainer
  telegramHost?: ReplyDrainer
  larkHost?: ReplyDrainer
  imessageHost?: ReplyDrainer
}

/** Wakes every drainer of the shared reply outbox. */
export function wakeReplyDrainers(runtime: ReplyDrainers): void {
  ;[
    runtime.getConnectorCloud?.(),
    runtime.telegramHost,
    runtime.larkHost,
    runtime.imessageHost,
    dingTalkHostFor(runtime)?.service
  ].forEach((drainer) => drainer?.repliesFilled())
}
