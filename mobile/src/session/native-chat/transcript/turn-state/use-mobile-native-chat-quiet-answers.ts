import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { nativeChatAutomationTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatActingTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { nativeChatUndrawnQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'

const NO_ROWS: ReadonlySet<number> = new Set()

/** The turn facts a bot's quiet answers read by, and the replies that draw nothing, by row index. */
export function useMobileNativeChatQuietAnswers({
  enabled,
  rows,
  turnKeys,
  receipts,
  inLiveWorkingTurn
}: {
  enabled: boolean
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
  inLiveWorkingTurn: (index: number) => boolean
}): {
  automationTurns: ReadonlySet<string>
  actingTurns: ReadonlySet<string>
  /** The replies alone. */
  undrawnReplies: ReadonlySet<number>
  undrawnRows: ReadonlySet<number>
} {
  const botAnswers = useMobileNativeChatBotAnswers()
  const automationTurns = useMemo(
    () => nativeChatAutomationTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const actingTurns = useMemo(() => nativeChatActingTurnKeys(rows, turnKeys), [rows, turnKeys])
  const undrawnReplies = useMemo(
    () =>
      enabled
        ? nativeChatUndrawnQuietAnswers(rows, turnKeys, {
            automationTurns,
            actingTurns,
            working: inLiveWorkingTurn,
            botAnswers,
            receipts
          })
        : NO_ROWS,
    [actingTurns, automationTurns, botAnswers, enabled, inLiveWorkingTurn, receipts, rows, turnKeys]
  )
  const undrawnRows = useMemo(() => {
    const boundaries = rows.flatMap((row, index) =>
      isAgentSessionReplyBoundary(row) ? [index] : []
    )
    if (boundaries.length === 0) {
      return undrawnReplies
    }
    return new Set([...undrawnReplies, ...boundaries])
  }, [rows, undrawnReplies])
  // One object across renders, so rows that read it keep their memoized props.
  return useMemo(
    () => ({ automationTurns, actingTurns, undrawnReplies, undrawnRows }),
    [actingTurns, automationTurns, undrawnReplies, undrawnRows]
  )
}
