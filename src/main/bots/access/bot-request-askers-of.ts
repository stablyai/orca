// Whom a request a bot's turn sends acts for, and who asked a turn a bot request opened, as Orca
// records them on the request for the bot it asks.
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  actsForOwner,
  distinctAskers,
  whoAsked,
  OWNER_ACTS_FOR,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'
import type { BotActingTurn, BotRequestActsFor } from './bot-request-asker'
import {
  typedInOrcaByPerson,
  typedOnAnotherDevice,
  type PersonSends
} from '../turns/bot-typed-in-orca'

/** Whether another bot's request joined a turn that goes on with an earlier one. */
export const requestJoined = (
  turn: Pick<BotActingTurn, 'goesOn'> & Partial<Pick<BotActingTurn, 'requestIds'>>
): boolean => turn.goesOn !== undefined && Boolean(turn.requestIds?.length)

/** The turn's askers, and someone Orca can't name when a paired device it can't place as the owner or
 *  a teammate typed in the turn, so the receiving bot never reads the request as the owner's. */
export function requestAskersOf(
  turn: Pick<BotActingTurn, 'askers' | 'typedByUnnamed' | 'goesOn' | 'reportFor'> &
    Partial<Pick<BotActingTurn, 'requestIds'>>
): BotRequestAsker[] {
  const { goesOn } = turn
  const { reportFor } = goesOn ?? turn
  if (reportFor) {
    return requestJoined(turn) ? distinctAskers([...reportFor, ...turn.askers]) : reportFor
  }
  const askers = goesOn ? distinctAskers([...turn.askers, ...requestAskersOf(goesOn)]) : turn.askers
  return turn.typedByUnnamed === true ? distinctAskers([...askers, { kind: 'unknown' }]) : askers
}

/** Who asked a request the turn sends: the turn Orca's continue goes on with, when it does. */
export const requestAskedBy = (
  turn: Pick<BotActingTurn, 'askedBy' | 'goesOn' | 'reportFor'>
): BotRequestAsker[] => {
  const { reportFor, askedBy } = turn.goesOn ?? turn
  return reportFor ?? askedBy
}

/** Whom a turn the owner typed acts for: its conversation's people, less a stale someone Orca couldn't
 *  name. Beside anyone else that one stays, or the request would read as a teammate's alone. */
export function ownerTypedActsFor(
  conversation: readonly BotRequestAsker[]
): readonly BotRequestAsker[] {
  const known = conversation.filter((asker) => asker.kind !== 'unknown')
  if (known.length === 0) {
    return OWNER_ACTS_FOR
  }
  return actsForOwner(known) ? known : conversation
}

/** The turn, also acting for whom a paired computer's sending turn acted for. They join its own
 *  askers, never replace them, and a mixed list is held to its least trusted: never wider. */
export function withCarriedAskers<T extends Pick<BotActingTurn, 'askers' | 'askedBy' | 'isFor'>>(
  turn: T,
  carried: readonly BotRequestAsker[] = [],
  /** Whom that computer says the turn is for; an older one only sends `carried`. */
  isFor: readonly BotRequestAsker[] = []
): T {
  return carried.length + isFor.length === 0
    ? turn
    : {
        ...turn,
        askers: distinctAskers([...turn.askers, ...carried]),
        askedBy: distinctAskers([...turn.askedBy, ...carried]),
        isFor: {
          ...turn.isFor,
          people: distinctAskers([
            ...(turn.isFor?.people ?? turn.askers),
            ...(isFor.length > 0 ? isFor : carried)
          ]),
          asked: [...(turn.isFor?.asked ?? []), ...whoAsked(isFor)]
        }
      }
}

/** Who asked a turn bot requests opened (`records`, as Orca keeps them): who each request records,
 *  the owner when they typed in the turn themselves, and someone Orca can't name for a paired
 *  device it can't place as the owner. A status asks for no work, so beside anyone who typed in the
 *  turn it asked for none of it; alone, it is still who asked. */
export function requestTurnAskedBy(
  records: readonly (BotRequestActsFor | null)[],
  window: readonly AgentJournalRenderItem[],
  sends: PersonSends,
  /** A paired device Orca can't place as the owner typed in the turn, as the turn's read found. */
  typedByAnother: boolean
): BotRequestAsker[] {
  // A device's message is never the owner's: with one in the turn, its stamp is read before any
  // lookup of its send; with none, the turn's read already said so of every message.
  const owner = window.some(
    (item) => (!typedByAnother || !typedOnAnotherDevice(item)) && typedInOrcaByPerson(item, sends)
  )
  return distinctAskers([
    ...records
      .filter((record) => !(owner || typedByAnother) || !record?.wantsNothing)
      .flatMap(
        (record): readonly BotRequestAsker[] =>
          record?.askedBy ?? record?.askers ?? [{ kind: 'unknown' }]
      ),
    ...(owner ? OWNER_ACTS_FOR : []),
    ...(typedByAnother ? [{ kind: 'unknown' as const }] : [])
  ])
}
