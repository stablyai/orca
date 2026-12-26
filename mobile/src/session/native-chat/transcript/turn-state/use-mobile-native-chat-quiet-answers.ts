import { useMemo } from 'react'
import {
  isBackgroundTaskBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatWorkRunMember } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'
import { nativeChatAutomationTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatActingTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { nativeChatUndrawnQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'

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
  const botAnswers = useMobileNativeChatBotAnswers()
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
    const hidden: number[] = []
    const commands: number[] = []
    rows.forEach((row, index) => {
      if (isAgentSessionReplyBoundary(row)) {
        hidden.push(index)
      } else if (
        enabled &&
        turnKeys[index] !== undefined &&
        inLiveWorkingTurn(index) &&
        row.blocks.some((block) => isBackgroundTaskBlock(block) && block.kind === 'command')
      ) {
        commands.push(index)
      }
    })
    if (commands.length > 0) {
      const told = mobileNativeChatRowsToldBySteps(
        rows,
        turnKeys,
        quiet,
        (_, index) =>
          inLiveWorkingTurn(index) &&
          rows[index]!.role === 'assistant' &&
          nativeChatWorkRunMember(rows[index]!, false, false) !== null,
        commands
      )
      for (const index of told) {
        hidden.push(index)
      }
    }
    return hidden.length === 0 ? quiet : new Set([...quiet, ...hidden])
  }, [actingTurns, automationTurns, botAnswers, enabled, inLiveWorkingTurn, rows, turnKeys])
  // One object across renders, so rows that read it keep their memoized props.
  return useMemo(
    () => ({ automationTurns, actingTurns, undrawnRows }),
    [actingTurns, automationTurns, undrawnRows]
  )
}
