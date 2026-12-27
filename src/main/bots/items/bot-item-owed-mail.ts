import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemMail, BotItemMailResult } from './bot-items-schema'

/** Send every page of owed item mail, moving past a mail that fails so the rest still go. */
export async function sendOwedBotItemMailOnce(
  store: BotItemsRemote,
  sendMail: (mail: BotItemMail) => Promise<BotItemMailResult>,
  onError: (error: unknown) => void
): Promise<void> {
  let after = 0
  for (;;) {
    const { mails, through } = await store.owedMail(after)
    if (through === null) {
      return
    }
    const sent: number[] = []
    const skipped: number[] = []
    for (const mail of mails) {
      try {
        const result = await sendMail(mail)
        if (result) {
          const omitted = result === true ? null : new Set(result.skipped)
          for (const { event } of mail.changes) {
            const acknowledged = omitted?.has(event.id) ? skipped : sent
            acknowledged.push(event.id)
          }
        }
      } catch (error) {
        // Left owed: the next write or startup sends it under the same id.
        onError(error)
      }
    }
    if (sent.length || skipped.length) {
      await store.markMailSent(sent, skipped)
    }
    after = through
  }
}
