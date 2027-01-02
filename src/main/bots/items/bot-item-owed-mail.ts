import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemMail } from './bot-items-schema'

/** Send every page of owed item mail, moving past a mail that fails so the rest still go. */
export async function sendOwedBotItemMailOnce(
  store: Pick<BotItemsRemote, 'owedMail' | 'markMailSent'>,
  sendMail: (mail: BotItemMail) => Promise<boolean>,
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
        if (await sendMail(mail)) {
          sent.push(...mail.changes.map(({ event }) => event.id))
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
