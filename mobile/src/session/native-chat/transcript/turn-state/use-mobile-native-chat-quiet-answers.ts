import { useMemo } from 'react'
import {
  isBackgroundTaskBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatWorkRunMember } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'
import { nativeChatAutomationTurnKeys } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-automation-turns'
import { nativeChatQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-acting-turns'
import { nativeChatUndrawnQuietAnswers } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { isAgentSessionReplyBoundary } from '../../../../../../src/shared/agent-session/journal/agent-session-reply-boundary'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { useMobileNativeChatLatestTask } from '../tool-results/mobile-native-chat-launched-tasks'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'

const NO_ROWS: ReadonlySet<number> = new Set()
const NO_TOLD_ROWS: readonly number[] = []

/** The turn facts quiet answers read by, and the replies that draw nothing, by row index. */
export function useMobileNativeChatQuietAnswers({
  enabled,
  rows,
  turnKeys,
  turnDiffs,
  inLiveWorkingTurn,
  stepTurn,
  receipts
}: {
  enabled: boolean
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  /** By the row each draws under. */
  turnDiffs: ReadonlyMap<string, unknown>
  inLiveWorkingTurn: (index: number) => boolean
  stepTurn: ((index: number) => boolean) | undefined
  receipts?: ReadonlyMap<string, unknown> | null
}): {
  automationTurns: ReadonlySet<string>
  actingTurns: ReadonlySet<string>
  markerAnswers: ReadonlyMap<number, number>
  /** Reply boundaries still separate the live line from the preceding run. */
  undrawnContent: ReadonlySet<number>
  undrawnRows: ReadonlySet<number>
} {
  const botAnswers = useMobileNativeChatBotAnswers()
  const automationTurns = useMemo(
    () => nativeChatAutomationTurnKeys(rows, turnKeys),
    [rows, turnKeys]
  )
  const quietAnswers = useMemo(
    () =>
      nativeChatQuietAnswers(rows, turnKeys, {
        changedFiles: (_, message) => turnDiffs.has(message.id),
        botAnswers
      }),
    [botAnswers, rows, turnDiffs, turnKeys]
  )
  const { actingTurns, markerAnswers } = quietAnswers
  const isLatest = useMobileNativeChatLatestTask()
  const toldRows = useMemo(() => {
    if (!enabled || !isLatest || !stepTurn) {
      return NO_TOLD_ROWS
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
      return NO_TOLD_ROWS
    }
    return mobileNativeChatRowsToldBySteps(
      rows,
      turnKeys,
      // An undrawn reply lists no steps.
      NO_ROWS,
      (_, index) => {
        if (!stepTurn(index)) {
          return false
        }
        const row = rows[index]!
        return (
          row.role === 'assistant' &&
          nativeChatWorkRunMember(row, receipts?.has(row.id) === true, false) !== null
        )
      },
      { commands, isLatest }
    )
  }, [enabled, isLatest, receipts, rows, stepTurn, turnKeys])
  const undrawnContent = useMemo(
    () =>
      enabled
        ? nativeChatUndrawnQuietAnswers(rows, turnKeys, {
            ...quietAnswers,
            automationTurns,
            toldRows,
            working: inLiveWorkingTurn
          })
        : NO_ROWS,
    [automationTurns, enabled, inLiveWorkingTurn, quietAnswers, rows, toldRows, turnKeys]
  )
  const undrawnRows = useMemo(() => {
    const boundaries = rows.flatMap((row, index) =>
      isAgentSessionReplyBoundary(row) ? [index] : []
    )
    return boundaries.length === 0 ? undrawnContent : new Set([...undrawnContent, ...boundaries])
  }, [rows, undrawnContent])
  // One object across renders, so rows that read it keep their memoized props.
  return useMemo(
    () => ({ automationTurns, actingTurns, markerAnswers, undrawnContent, undrawnRows }),
    [actingTurns, automationTurns, markerAnswers, undrawnContent, undrawnRows]
  )
}
