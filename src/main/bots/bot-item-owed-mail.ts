import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemMail, BotItemRecord } from './bot-items-schema'
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'

/** Send every page of owed item mail, moving past a mail that fails so the rest still go. */
export async function sendOwedBotItemMailOnce(
  store: BotItemsRemote,
  sendMail: (mail: BotItemMail) => Promise<boolean>,
  onError: (error: unknown) => void,
  onClosedItemsSent: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId'>[]) => void
): Promise<void> {
  let after = 0
  for (;;) {
    const { mails, through } = await store.owedMail(after)
    if (through === null) {
      return
    }
    const sent: number[] = []
    const closed: BotItemRecord[] = []
    for (const mail of mails) {
      try {
        if (await sendMail(mail)) {
          sent.push(...mail.changes.map(({ event }) => event.id))
          closed.push(
            ...mail.changes
              .filter(({ item }) => !isOpenBotItemStatus(item.status))
              .map(({ item }) => item)
          )
        }
      } catch (error) {
        // Left owed: the next write or startup sends it under the same id.
        onError(error)
      }
    }
    if (sent.length > 0) {
      await store.markMailSent(sent)
      onClosedItemsSent(closed)
    }
    after = through
  }
}
