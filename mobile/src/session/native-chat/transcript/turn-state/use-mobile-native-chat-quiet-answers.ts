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
import { useMobileNativeChatLatestTask } from '../tool-results/mobile-native-chat-launched-tasks'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'

const NO_ROWS: ReadonlySet<number> = new Set()

/** The turn facts a bot's quiet answers read by, and the replies that draw nothing, by row index. */
export function useMobileNativeChatQuietAnswers({
  enabled,
  rows,
  turnKeys,
  inLiveWorkingTurn,
  stepTurn,
  receipts
}: {
  enabled: boolean
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  inLiveWorkingTurn: (index: number) => boolean
  stepTurn: ((index: number) => boolean) | undefined
  receipts?: ReadonlyMap<string, unknown> | null
}): {
  automationTurns: ReadonlySet<string>
  actingTurns: ReadonlySet<string>
  /** Reply boundaries still separate the live line from the preceding run. */
  undrawnContent: ReadonlySet<number>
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
            botAnswers
          })
        : NO_ROWS,
    [actingTurns, automationTurns, botAnswers, enabled, inLiveWorkingTurn, rows, turnKeys]
  )
  const isLatest = useMobileNativeChatLatestTask()
  const undrawnContent = useMemo(() => {
    if (!enabled || !isLatest || !stepTurn) {
      return undrawnReplies
    }
    const commands: number[] = []
    rows.forEach((row, index) => {
      if (
        turnKeys[index] !== undefined &&
        stepTurn(index) &&
        row.blocks.some((block) => isBackgroundTaskBlock(block) && block.kind === 'command')
      ) {
        commands.push(index)
      }
    })
    if (commands.length === 0) {
      return undrawnReplies
    }
    const told = mobileNativeChatRowsToldBySteps(
      rows,
      turnKeys,
      undrawnReplies,
      (_, index) => {
        const row = rows[index]!
        return (
          stepTurn(index) &&
          row.role === 'assistant' &&
          nativeChatWorkRunMember(row, receipts?.has(row.id) === true, false) !== null
        )
      },
      { commands, isLatest }
    )
    return told.length === 0 ? undrawnReplies : new Set([...undrawnReplies, ...told])
  }, [enabled, isLatest, receipts, rows, stepTurn, turnKeys, undrawnReplies])
  const undrawnRows = useMemo(() => {
    const boundaries = rows.flatMap((row, index) =>
      isAgentSessionReplyBoundary(row) ? [index] : []
    )
    return boundaries.length === 0 ? undrawnContent : new Set([...undrawnContent, ...boundaries])
  }, [rows, undrawnContent])
  // One object across renders, so rows that read it keep their memoized props.
  return useMemo(
    () => ({ automationTurns, actingTurns, undrawnContent, undrawnRows }),
    [actingTurns, automationTurns, undrawnContent, undrawnRows]
  )
}
