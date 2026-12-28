import { useMemo, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatSettledTurns } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import type { AgentSessionLatestTurn } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentHostClock } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { selectStructuredAgentTurnBars } from '../../../../../../shared/agent-session/view/structured-agent-session-turn-timing'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  stepStructuredAgentTurnClock,
  type StructuredAgentTurnClockLatch
} from '../../../../../../shared/native-chat/transcript/turns/structured-agent-turn-clock-anchor'

/** Use journal durations and latch host-to-client clock conversion once per live turn to avoid clock skew. */
export function useStructuredAgentTurnTiming(
  {
    items,
    submissions,
    latestTurn,
    hostClock
  }: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    latestTurn?: AgentSessionLatestTurn | null
    hostClock?: StructuredAgentHostClock | null
  },
  turnId: string | null
): {
  settledTurns: NativeChatSettledTurns
  workingStartedAt: number | null
  stopTaken: boolean
  /** Client minus host clock, held for the turn; absent when its host sent no clock. */
  hostClockOffsetMs?: number
} {
  // Turn timing never reads reply text, so a streaming reply keeps the memo.
  const rows = rowsBesideStreamedText(items)
  const { settledTurns, runningTiming, stopTaken } = useMemo(
    () => selectStructuredAgentTurnBars(rows, submissions, turnId, latestTurn),
    [rows, submissions, turnId, latestTurn]
  )
  const [latch, setLatch] = useState<StructuredAgentTurnClockLatch | null>(null)
  // Derive during render so the first paint of each turn already uses its correct start.
  const step = stepStructuredAgentTurnClock({
    timing: runningTiming,
    turnId,
    now: Date.now,
    hostClock,
    latch
  })
  if (step.latch !== latch) {
    setLatch(step.latch)
  }
  const { firstSeenAt, hostNow } = step.latch ?? {}
  const hostClockOffsetMs =
    firstSeenAt === undefined || hostNow === undefined ? undefined : firstSeenAt - hostNow
  return { settledTurns, workingStartedAt: step.workingStartedAt, stopTaken, hostClockOffsetMs }
}
