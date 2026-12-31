// What the chat where a member asked hears of their wish. The item itself is never named there: its
// commands don't show it to the bot, and the member doesn't see it.
import { fenceQuotedText, inlineUntrusted } from '#shared/quoted-text-fence'
import type { BotItemMail } from './bot-items-schema'

const spoken = (words: string): string =>
  `Tell them here in one short message, in the language you speak with them: "${words}"`

/** Null for a write on any other item. */
export function botItemWishMail(
  changes: BotItemMail['changes'],
  ownerName: string | null
): { subject: string; body: string } | null {
  const found = changes.find(({ item }) => item.wish)
  const wish = found?.item.wish
  if (!found || !wish) {
    return null
  }
  const { actor } = found.event
  const person = actor.kind === 'owner' ? (actor.person?.name ?? ownerName) : null
  const who = (person && inlineUntrusted(person, 120)) || 'Your owner'
  const what = `your ${wish.file} ("${inlineUntrusted(found.item.title)}")`
  const how = changes.find(({ event }) => event.data.wish !== undefined)?.event.data.wish
  switch (how) {
    case 'yes': {
      const said = wish.reworded
        ? `${who} approved it with a changed wording. I saved it.`
        : `${who} approved it. I saved it.`
      return {
        subject: `${who} approved a change to ${what}`,
        body: `${who} approved the change to ${what} that was asked for in this chat. Orca has already saved it, so don't write it yourself.\n${spoken(said)}`
      }
    }
    case 'no':
      return {
        subject: `${who} declined a change to ${what}`,
        body: `${who} declined the change to ${what} that was asked for in this chat. Don't save it another way.\n${spoken(`${who} said no, so I didn't save it.`)}`
      }
    case 'saved':
      return {
        subject: `A change to ${what} is already saved`,
        body: `The change to ${what} that was asked for in this chat is already there. There is nothing left to do.\n${spoken('This is already saved.')}`
      }
    case 'gone':
      return {
        subject: `A line to remove from ${what} is no longer there`,
        body: `The line that was to be removed from ${what} is no longer there. There is nothing left to do.\n${spoken('That line is no longer there.')}`
      }
    default: {
      const said = changes.find(({ event }) => event.kind === 'commented')?.event.data.text
      return typeof said === 'string'
        ? {
            subject: `${who} wrote about a change to ${what}`,
            body: `${who} wrote about the change to ${what} that was asked for in this chat:\n${fenceQuotedText(said)}\nNothing is saved yet, and this is no yes. Make a new version of the change that follows it.`
          }
        : null
    }
  }
}
