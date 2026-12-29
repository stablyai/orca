import { useCallback, useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatEarlierSetupRows } from '../bot-cards/mobile-native-chat-setup-run'
import { mobileNativeChatTurnEffects } from '../projection/mobile-native-chat-turn-effects'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { mobileNativeChatSettledReplyActions } from './mobile-native-chat-reply-actions'
import type { MobileNativeChatTurnRow } from '../projection/use-mobile-native-chat-row-props'

/** Which replies end their turn, the rows such a reply speaks for (added to the undrawn ones), and each
 *  row's part in it. */
export function useMobileNativeChatTurnEffects(
  {
    rows,
    setupRows = rows,
    turnKeys,
    inLiveWorkingTurn,
    isWorking
  }: {
    rows: readonly NativeChatMessage[]
    /** Draw-ordered rows before note/image folds (neither touches Google setup status lines). */
    setupRows?: readonly NativeChatMessage[]
    turnKeys: readonly (string | undefined)[]
    inLiveWorkingTurn: (index: number) => boolean
    isWorking: boolean
  },
  undrawn: ReadonlySet<number>,
  /** Turns that said nothing worth a row, by their rows' ids. */
  quietIds: ReadonlySet<string> | undefined,
  /** Rows drawn as an answered prompt, without their Copy. */
  receipts: ReadonlyMap<string, unknown> | null | undefined
): {
  /** One object until one of them changes. */
  drawn: {
    /** Settled replies that draw copy and ⋯. */
    replyActionIndices: ReadonlySet<number>
    undrawnRows: ReadonlySet<number>
    /** Notes whose changes their reply says, so only their questions draw. */
    othersInReply: ReadonlySet<number>
  }
  effectProps: (
    index: number,
    messageId: string
  ) => Pick<MobileNativeChatTurnRow, 'turnEffects' | 'effectPlace'>
} {
  const botAnswers = useMobileNativeChatBotAnswers()
  // Copy and ⋯ mark the end of the agent's work: none on its newest reply while it still works.
  const replyActionIndices = useMemo(
    () =>
      mobileNativeChatSettledReplyActions(
        rows,
        turnKeys,
        inLiveWorkingTurn,
        isWorking,
        // Outside a bot's chat a hidden marker leaves them to the reply above it.
        botAnswers || undrawn.size === 0 ? undefined : (index) => undrawn.has(index)
      ),
    [botAnswers, undrawn, isWorking, rows, turnKeys, inLiveWorkingTurn]
  )
  const effects = useMemo(
    () =>
      mobileNativeChatTurnEffects(
        rows,
        turnKeys,
        // A reply that draws nothing can't speak for what changed.
        new Set(
          [...replyActionIndices].filter(
            (index) =>
              !undrawn.has(index) &&
              !quietIds?.has(rows[index]!.id) &&
              !receipts?.has(rows[index]!.id)
          )
        )
      ),
    [rows, turnKeys, replyActionIndices, undrawn, quietIds, receipts]
  )
  const earlierSetupRows = useMemo(() => mobileNativeChatEarlierSetupRows(setupRows), [setupRows])
  const undrawnRows = useMemo(
    () =>
      effects.hidden.size + earlierSetupRows.size > 0
        ? new Set([...undrawn, ...effects.hidden, ...earlierSetupRows])
        : undrawn,
    [undrawn, effects, earlierSetupRows]
  )
  const othersInReply = useMemo(
    () =>
      new Set([...effects.places].flatMap(([index, place]) => (place === 'items' ? [index] : []))),
    [effects]
  )
  const effectProps = useCallback(
    (index: number, messageId: string) => {
      const turnEffects = effects.byReply.get(messageId)
      const effectPlace = effects.places.get(index)
      return { ...(turnEffects ? { turnEffects } : {}), ...(effectPlace ? { effectPlace } : {}) }
    },
    [effects]
  )
  const drawn = useMemo(
    () => ({ replyActionIndices, undrawnRows, othersInReply }),
    [replyActionIndices, undrawnRows, othersInReply]
  )
  return { drawn, effectProps }
}
