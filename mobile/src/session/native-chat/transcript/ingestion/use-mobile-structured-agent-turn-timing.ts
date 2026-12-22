import { useMemo, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatSettledTurns } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { AgentSessionLatestTurn } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { StructuredAgentHostClock } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { rowsBesideStreamedText } from '../../../../../../src/shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { selectStructuredAgentTurnBars } from '../../../../../../src/shared/agent-session/view/structured-agent-session-turn-timing'
import {
  stepStructuredAgentTurnClock,
  type StructuredAgentTurnClockLatch
} from '../../../../../../src/shared/native-chat/transcript/turns/structured-agent-turn-clock-anchor'

// Use journal durations and latch the host-to-phone start conversion once per turn so counters remain skew-free.
export function useMobileStructuredAgentTurnTiming(
  {
    items,
    submissions,
    latestTurn,
    unloadedTurns,
    working,
    hostClock
  }: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    latestTurn?: AgentSessionLatestTurn | null
    unloadedTurns?: readonly AgentSessionLatestTurn[]
    working?: boolean
    hostClock?: StructuredAgentHostClock | null
  },
  turnId: string | null
): {
  settledTurns: NativeChatSettledTurns
  turnJournal: NativeChatTurnJournal
  workingStartedAt: number | null
} {
  const timingRows = rowsBesideStreamedText(items)
  const { settledTurns, runningTiming } = useMemo(
    () => selectStructuredAgentTurnBars(timingRows, submissions, turnId, latestTurn, unloadedTurns),
    [timingRows, submissions, turnId, latestTurn, unloadedTurns]
  )
  const turnJournal = useMemo(
    () => ({
      items,
      submissions,
      latestTurn,
      unloadedTurns,
      ...(working !== undefined ? { working } : {})
    }),
    [items, submissions, latestTurn, unloadedTurns, working]
  )
  const [latch, setLatch] = useState<StructuredAgentTurnClockLatch | null>(null)
  // Derive during render so a new turn’s first paint counts from its correct start.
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
  return { settledTurns, turnJournal, workingStartedAt: step.workingStartedAt }
}
