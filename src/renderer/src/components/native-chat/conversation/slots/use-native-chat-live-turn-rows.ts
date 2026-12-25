import { useMemo, useState } from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatLiveTail,
  type NativeChatLiveTail
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatLiveStep } from '../turns/NativeChatLiveClock'

export const NO_LIVE_TURN_ROWS: readonly NativeChatMessage[] = []
const NOT_WORKING: NativeChatLiveTail = { kind: 'quiet' }

/** The rows while any is in the live turn, and what that turn is doing at its end. Both read the saved
 *  rows, which hold while a reply's words grow, so a streamed frame reads none. */
export function useNativeChatLiveTurnRows(
  structureRows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  liveTurnKey: string | undefined,
  working: boolean,
  unresolvedRowIds: ReadonlySet<string> | undefined
): { liveTurnRows: readonly NativeChatMessage[]; liveTail: NativeChatLiveTail } {
  return useMemo(() => {
    const inLiveTurn = (index: number): boolean =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(structureRows[index]!.id)
      )
    return {
      liveTurnRows:
        working && structureRows.some((_, index) => inLiveTurn(index))
          ? structureRows
          : NO_LIVE_TURN_ROWS,
      liveTail: working ? nativeChatLiveTail(structureRows, inLiveTurn) : NOT_WORKING
    }
  }, [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds])
}

type SeenStep = { key: string; startedAt: number | null; current: boolean }

type LiveStepSource = {
  transcriptKey: string
  liveTurnKey: string | undefined
  session: Pick<NativeChatLiveSession, 'agent' | 'readCurrent' | 'readPhase'>
  journalItems?: readonly AgentJournalRenderItem[]
  hostClockOffsetMs?: number
  /** A retry, compaction or other named activity takes the quiet line, whose clock starts after it. */
  heldUp: boolean
}

/** The host's time for the step on the turn's latched clock, else when this chat saw it begin. A step
 *  that began while the chat was behind its host, before or after, has no known start. */
function seeStep(
  seen: SeenStep | null,
  tail: NativeChatLiveTail,
  source: LiveStepSource,
  readClock: () => number
): SeenStep {
  const { transcriptKey, session, journalItems, hostClockOffsetMs, heldUp } = source
  const turnKey = `${transcriptKey}:${source.liveTurnKey ?? ''}`
  const current = session.readCurrent ?? session.readPhase === 'ready'
  const holdKey = `${turnKey}:held`
  const key =
    tail.kind === 'quiet' && heldUp
      ? holdKey
      : `${turnKey}:${tail.kind}:${tail.kind === 'reply' ? '' : (tail.id ?? '')}`
  if (seen?.key === key) {
    return seen.current === current ? seen : { ...seen, current }
  }
  const now = readClock()
  let hostStart: number | undefined
  if (tail.kind === 'running') {
    hostStart = journalItems?.findLast(
      ({ itemId, body }) =>
        body.kind === 'tool-call' && (body.callId ?? itemId) === tail.call.callId
    )?.observedAt
  } else if (tail.kind === 'quiet' && seen?.key !== holdKey) {
    hostStart = tail.startedAt
  }
  if (hostStart !== undefined && hostClockOffsetMs !== undefined) {
    return { key, startedAt: Math.min(now, hostStart + hostClockOffsetMs), current }
  }
  const witnessed = current && seen?.current === true && seen.key.startsWith(`${transcriptKey}:`)
  // As the turn's own clock does, a call from a host that sends no clock counts from first sight.
  const counts = witnessed || (tail.kind === 'running' && hostStart !== undefined)
  return { key, startedAt: counts ? now : null, current }
}

/** The live step and when it began. */
export function useNativeChatLiveStep(
  tail: NativeChatLiveTail,
  source: LiveStepSource
): NativeChatLiveStep {
  const [seen, setSeen] = useState<SeenStep | null>(null)
  // Derive during render so a step's first paint already has its start.
  const step = seeStep(seen, tail, source, Date.now)
  if (step !== seen) {
    setSeen(step)
  }
  const call = tail.kind === 'running' ? tail.call : undefined
  const { startedAt } = step
  return useMemo(() => ({ call, startedAt }), [call, startedAt])
}
