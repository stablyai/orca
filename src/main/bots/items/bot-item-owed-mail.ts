import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemMail } from './bot-items-schema'

export type BotItemMailResult = boolean | { deferred: Set<number> }
export type SendBotItemMail = (mail: BotItemMail) => Promise<BotItemMailResult>

/** Send every page of owed item mail, moving past a mail that fails so the rest still go. */
export async function sendOwedBotItemMailOnce(
  store: BotItemsRemote,
  sendMail: SendBotItemMail,
  onError: (error: unknown) => void
): Promise<void> {
  let after = 0
  for (;;) {
    const { mails, through } = await store.owedMail(after)
    if (through === null) {
      return
    }
    const sent: number[] = []
    for (const mail of mails) {
      try {
        const result = await sendMail(mail)
        if (result) {
          for (const { event } of mail.changes) {
            if (result === true || !result.deferred.has(event.id)) {
              sent.push(event.id)
            }
          }
        }
      } catch (error) {
        // Left owed: the next write or startup sends it under the same id.
        onError(error)
      }
    }
    if (sent.length > 0) {
      await store.markMailSent(sent)
    }
    after = through
  }
}
