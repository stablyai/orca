import { useContext, useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatAutomationTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatActingTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { nativeChatUndrawnQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'

const NO_ROWS: ReadonlySet<number> = new Set()

/** The turn facts a bot's quiet answers read by, and the answers that draw nothing, by row index. */
export function useMobileNativeChatQuietAnswers({
  enabled,
  rows,
  turnKeys,
  inLiveWorkingTurn
}: {
  enabled: boolean
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  inLiveWorkingTurn: (index: number) => boolean
}): {
  automationTurns: ReadonlySet<string>
  actingTurns: ReadonlySet<string>
  undrawnRows: ReadonlySet<number>
} {
  const botAnswers = useContext(MobileNativeChatBotIdentityContext) !== null
  const automationTurns = useMemo(
    () => nativeChatAutomationTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const actingTurns = useMemo(() => nativeChatActingTurnKeys(rows, turnKeys), [rows, turnKeys])
  const undrawnRows = useMemo(() => {
    const quiet =
      enabled && botAnswers
        ? nativeChatUndrawnQuietAnswers(rows, turnKeys, {
            automationTurns,
            actingTurns,
            working: inLiveWorkingTurn
          })
        : NO_ROWS
    if (!enabled) {
      return quiet
    }
    const boundaries = rows.flatMap((row, index) =>
      isAgentSessionReplyBoundary(row) ? [index] : []
    )
    if (boundaries.length === 0) {
      return quiet
    }
    return new Set([...quiet, ...boundaries])
  }, [actingTurns, automationTurns, botAnswers, enabled, inLiveWorkingTurn, rows, turnKeys])
  // One object across renders, so rows that read it keep their memoized props.
  return useMemo(
    () => ({ automationTurns, actingTurns, undrawnRows }),
    [actingTurns, automationTurns, undrawnRows]
  )
}
