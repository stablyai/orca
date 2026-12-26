import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  drawsOnlyQuietMarker,
  nativeChatUndrawnQuietAnswers
} from '../../../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import {
  nativeChatSideChatForkPoint,
  nativeChatSlotOffersFork,
  type NativeChatSideChatForkOffer,
  type NativeChatSideChatForkPoint
} from '../../messages/actions/native-chat-side-chat-fork-point'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type { NativeChatMessageSlot } from './native-chat-transcript-slots'

type ForkRow = Pick<NativeChatMessageSlot, 'message' | 'turnKey' | 'activeTurnIsWorking'>

type UndrawnAnswerSlots = {
  /** By index. */
  rows: ReadonlySet<number>
  /** A later turn's undrawn answer is newer than this response. */
  inLaterTurn: (slot: NativeChatMessageSlot) => boolean
  /** Where the side chat forks: through an undrawn answer that offers Fork when it is newer than
   *  `newestOffered`. */
  forkPoint: (
    newestOffered: NativeChatMessageSlot | undefined,
    offer: NativeChatSideChatForkOffer,
    working: boolean
  ) => NativeChatSideChatForkPoint
}

const NO_UNDRAWN_ANSWERS: UndrawnAnswerSlots = {
  rows: new Set(),
  inLaterTurn: () => false,
  forkPoint: (newestOffered, _offer, working) => nativeChatSideChatForkPoint(newestOffered, working)
}

/** The bot answers that take no slot (`nativeChatUndrawnQuietAnswers`), and any chat's marker in a
 *  turn that is leaving. They still answer their turns, so an earlier row must not stand in as the
 *  newest response or the side chat's fork. */
export function nativeChatUndrawnAnswerSlots(
  input: Pick<NativeChatTranscriptSlotsInput, 'botAnswers' | 'turnKeys'>,
  messages: readonly NativeChatMessage[],
  turns: {
    automationTurns: ReadonlySet<string>
    actingTurns: ReadonlySet<string>
    /** Whether each row's turn still works, as its slot reads it. */
    workingRows: readonly boolean[]
    /** The rows quiet turns hide, and those of quiet turns still fading out. */
    quietRows: { hidden: ReadonlySet<number>; leaving: ReadonlySet<number> }
  }
): UndrawnAnswerSlots {
  // A silent turn's bar fades out without its marker, or the line that stands for it.
  const leaving = [...turns.quietRows.leaving].filter((index) =>
    drawsOnlyQuietMarker(messages[index]!)
  )
  if (!input.botAnswers) {
    return leaving.length > 0
      ? { ...NO_UNDRAWN_ANSWERS, rows: new Set(leaving) }
      : NO_UNDRAWN_ANSWERS
  }
  const { turnKeys } = input
  const undrawn = nativeChatUndrawnQuietAnswers(messages, turnKeys, {
    automationTurns: turns.automationTurns,
    actingTurns: turns.actingTurns,
    working: (index) => turns.workingRows[index]!
  })
  const rows = leaving.length > 0 ? new Set([...undrawn, ...leaving]) : undrawn
  const shown = [...rows].filter((index) => !turns.quietRows.hidden.has(index))
  const row = (index: number): ForkRow => ({
    message: messages[index]!,
    turnKey: turnKeys[index],
    activeTurnIsWorking: turns.workingRows[index]!
  })
  const newestAfter = (
    slot: NativeChatMessageSlot | undefined,
    matches: (index: number) => boolean = () => true
  ): number | undefined => {
    const newest = shown.findLast(matches)
    return newest !== undefined && (slot === undefined || messages.indexOf(slot.message) < newest)
      ? newest
      : undefined
  }
  return {
    rows,
    inLaterTurn: (slot) => {
      const newest = newestAfter(slot)
      return newest !== undefined && turnKeys[newest] !== slot.turnKey
    },
    forkPoint: (newestOffered, offer, working) => {
      const newest = newestAfter(newestOffered, (index) =>
        nativeChatSlotOffersFork(row(index), offer)
      )
      return nativeChatSideChatForkPoint(
        newest === undefined ? newestOffered : row(newest),
        working
      )
    }
  }
}
