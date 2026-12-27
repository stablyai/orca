import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatAutomationTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { nativeChatUndrawnQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'

const NO_ROWS: ReadonlySet<number> = new Set()

/** The turn facts quiet answers read by, and the replies that draw nothing, by row index. */
export function useMobileNativeChatQuietAnswers({
  enabled,
  rows,
  turnKeys,
  changedTurns,
  inLiveWorkingTurn
}: {
  enabled: boolean
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  changedTurns: ReadonlyMap<string, unknown>
  inLiveWorkingTurn: (index: number) => boolean
}): {
  automationTurns: ReadonlySet<string>
  actingTurns: ReadonlySet<string>
  answeredTurns: ReadonlySet<string>
  /** The replies alone. */
  undrawnReplies: ReadonlySet<number>
  undrawnRows: ReadonlySet<number>
} {
  const botAnswers = useMobileNativeChatBotAnswers()
  const automationTurns = useMemo(
    () => nativeChatAutomationTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const quietAnswers = useMemo(
    () => nativeChatQuietAnswers(rows, turnKeys, { changedTurns, botAnswers }),
    [botAnswers, changedTurns, rows, turnKeys]
  )
  const { actingTurns, answeredTurns } = quietAnswers
  const undrawnReplies = useMemo(
    () =>
      enabled
        ? nativeChatUndrawnQuietAnswers(rows, turnKeys, {
            ...quietAnswers,
            automationTurns,
            working: inLiveWorkingTurn
          })
        : NO_ROWS,
    [automationTurns, enabled, inLiveWorkingTurn, quietAnswers, rows, turnKeys]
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
    () => ({ automationTurns, actingTurns, answeredTurns, undrawnReplies, undrawnRows }),
    [actingTurns, answeredTurns, automationTurns, undrawnReplies, undrawnRows]
  )
}
