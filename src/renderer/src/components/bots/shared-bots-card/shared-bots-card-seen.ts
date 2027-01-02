// Which of the two cards about levels is somebody's, and which they have seen on this device. Each keeps
// its own mark: bots are listed one computer at a time, so an owned one may come after a Member's.
import { viewerLevelsNews } from '#shared/bots/sharing/bot-team-shares'

type CardKind = 'owner' | 'member'
type Seen = Readonly<Record<CardKind, boolean>>
type ListedBot = Parameters<typeof viewerLevelsNews>[0]

/** Beside the mark on each bot: that computer may be off when the card is closed. */
const SEEN_KEY = 'orca.sharedBotsCardSeen.v1'
const keyOf = (kind: CardKind): string => `${SEEN_KEY}.${kind}`

export function readCardsSeen(): Seen {
  try {
    const saved = window.localStorage
    // Before each card had its own mark, one stood for both.
    const both = saved.getItem(SEEN_KEY) !== null
    return {
      owner: both || saved.getItem(keyOf('owner')) !== null,
      member: both || saved.getItem(keyOf('member')) !== null
    }
  } catch {
    return { owner: false, member: false }
  }
}

export function saveCardSeen(kind: CardKind): void {
  try {
    window.localStorage.setItem(keyOf(kind), '1')
  } catch {
    // The marks on the bots still keep it away.
  }
}

export const isOfCard = (bot: ListedBot, kind: CardKind): boolean =>
  (bot.shareViewer === undefined) === (kind === 'owner')

/** Who owns bots that others had before levels gets the owner's card alone. `knowsLevels`: an older
 *  computer of theirs can't show it, so it keeps no Member's card away. */
export const cardKindOf = <T extends ListedBot>(
  bots: readonly T[],
  knowsLevels: (bot: T) => boolean
): CardKind =>
  bots.some(
    (bot) => isOfCard(bot, 'owner') && viewerLevelsNews(bot) !== undefined && knowsLevels(bot)
  )
    ? 'owner'
    : 'member'

/** Whether it was closed on another device. */
export const cardSeenElsewhere = (bots: readonly ListedBot[], kind: CardKind): boolean =>
  bots.some((bot) => isOfCard(bot, kind) && viewerLevelsNews(bot) === 'seen')
