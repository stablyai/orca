import type { BotItemsRemote } from './bot-items-ops'
import { BOT_ITEM_HANDOFF_EVENT, type BotItemMail } from './bot-items-schema'

/** Every page, moving past a mail that fails so the rest still go. */
export async function drainBotItemOutbox(
  store: BotItemsRemote,
  send: (mail: BotItemMail) => Promise<boolean>,
  warn: (error: unknown) => void
): Promise<void> {
  let after = 0
  for (;;) {
    const { mails, through } = await store.owedMail(after)
    if (through === null) {
      return
    }
    const sent: number[] = []
    const handoffs: number[] = []
    for (const mail of mails) {
      try {
        if (await send(mail)) {
          for (const { event } of mail.changes) {
            ;(event.kind === BOT_ITEM_HANDOFF_EVENT ? handoffs : sent).push(event.id)
          }
        }
      } catch (error) {
        // Left owed: the next write or startup sends it under the same id.
        warn(error)
      }
    }
    if (sent.length > 0 || handoffs.length > 0) {
      await store.markMailSent(sent, handoffs)
    }
    after = through
  }
}
