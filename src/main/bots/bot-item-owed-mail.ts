import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemMail } from './bot-items-schema'

/** Send every page of owed item mail, moving past a mail that fails so the rest still go.
 *  When `writes.sentWrites` advances while a mail was skipped (e.g. custody changed mid-flight),
 *  re-snapshots from the start so regrouped mail reaches the new chat immediately. */
export async function sendOwedBotItemMailOnce(
  store: BotItemsRemote,
  sendMail: (mail: BotItemMail) => Promise<boolean>,
  onError: (error: unknown) => void,
  writes?: { readonly sentWrites: number }
): Promise<void> {
  let retries = 0
  for (;;) {
    const writesBefore = writes?.sentWrites ?? 0
    let hadSkipped = false
    let after = 0
    for (;;) {
      const { mails, through } = await store.owedMail(after)
      if (through === null) {
        break
      }
      const sent: number[] = []
      for (const mail of mails) {
        try {
          if (await sendMail(mail)) {
            sent.push(...mail.changes.map(({ event }) => event.id))
          } else {
            hadSkipped = true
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
    if (!hadSkipped || !writes || writes.sentWrites === writesBefore || retries >= 4) {
      return
    }
    retries += 1
  }
}
