import type {
  NativeChatMessage,
  NativeChatTextBlock
} from '../../../../../shared/native-chat/native-chat-types'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureDetailText } from '../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { agentSessionFailureSentence } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import { latestProviderRetryReport } from '#shared/native-chat/transcript/notices/native-chat-provider-retry-runs'
import type { NativeChatUsageLimitCut } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import type { NativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'

const AGENT_WAIT_ID = 'agent-usage-limit-wait'

export type UsageLimitDockStop = {
  turnItemId: string
  block: NativeChatTextBlock
  failure: AgentSessionFailureFact
  detail?: string
  /** The agent waits the limit out in its open turn and goes on by itself. */
  agentContinues?: true
}

export type UsageLimitDockState = {
  scopeKey: string
  phase: 'idle' | 'active' | 'leaving'
  stop: UsageLimitDockStop | null
  /** False when the stop is still unresolved in the journal, but Continue/send is temporarily blocked or in flight. */
  actionable: boolean
}

export type UsageLimitDockTransitionInput = {
  scopeKey: string
  /** Current unresolved stop (null only when confirmed superseded/resumed in the journal). */
  current: UsageLimitDockStop | null
  /** Whether the current stop is actionable right now (`usageLimitTurnItemId !== null`). */
  actionable: boolean
  reducedMotion: boolean
}

export function initialUsageLimitDockState(
  scopeKey: string,
  current: UsageLimitDockStop | null,
  actionable: boolean
): UsageLimitDockState {
  return current
    ? { scopeKey, phase: 'active', stop: current, actionable }
    : { scopeKey, phase: 'idle', stop: null, actionable: false }
}

/** Pure dock stop lifecycle:
 *  - Scope change (host/session/epoch) clears immediately with no cross-chat fade.
 *  - Unresolved stop stays active even while temporarily non-actionable (sending/blocked/resuming).
 *  - Confirmed resume (`current === null` in same scope) fades once under normal motion, or clears
 *    immediately under reduced motion; a new stop interrupts an in-progress fade immediately. */
export function nextUsageLimitDockState(
  prev: UsageLimitDockState,
  input: UsageLimitDockTransitionInput
): UsageLimitDockState {
  if (prev.scopeKey !== input.scopeKey) {
    return initialUsageLimitDockState(input.scopeKey, input.current, input.actionable)
  }
  if (input.current !== null) {
    if (
      prev.phase === 'active' &&
      prev.stop === input.current &&
      prev.actionable === input.actionable
    ) {
      return prev
    }
    return {
      scopeKey: input.scopeKey,
      phase: 'active',
      stop: input.current,
      actionable: input.actionable
    }
  }
  if (prev.phase === 'active' && prev.stop !== null) {
    if (input.reducedMotion) {
      return { scopeKey: input.scopeKey, phase: 'idle', stop: null, actionable: false }
    }
    return {
      scopeKey: input.scopeKey,
      phase: 'leaving',
      stop: prev.stop,
      actionable: false
    }
  }
  if (prev.phase === 'leaving' && input.reducedMotion) {
    return { scopeKey: input.scopeKey, phase: 'idle', stop: null, actionable: false }
  }
  return prev
}

export function finishUsageLimitDockLeave(prev: UsageLimitDockState): UsageLimitDockState {
  return prev.phase === 'leaving'
    ? { scopeKey: prev.scopeKey, phase: 'idle', stop: null, actionable: false }
    : prev
}

/** The cut the dock's card shows: the journal cut, else the actionable id alone (fixtures, or
 *  callers that only provide it). */
export function nativeChatUsageLimitDockCut(
  view: Pick<NativeChatOrcaStopView, 'usageLimitCut' | 'usageLimitTurnItemId'>
): NativeChatUsageLimitCut | null {
  if (view.usageLimitCut !== undefined) {
    return view.usageLimitCut
  }
  return view.usageLimitTurnItemId !== null ? { turnItemId: view.usageLimitTurnItemId } : null
}

/** The turn whose pure usage-limit notice the transcript still draws: the current turn, unless the
 *  dock's card already says it. A past turn's notice draws nowhere. */
export function nativeChatTranscriptUsageLimitTurnItemId(
  view: Pick<NativeChatOrcaStopView, 'usageLimitCut' | 'usageLimitTurnItemId' | 'currentTurnItemId'>
): string | null {
  const current = view.currentTurnItemId ?? null
  return current !== null && current !== nativeChatUsageLimitDockCut(view)?.turnItemId
    ? current
    : null
}

/** Resolves the stop's notice block from projected messages, falling back to a synthetic block built
 *  from the journal cut so delayed or legacy projections never strand a stopped chat without recovery. */
export function resolveActiveUsageLimitStop(
  messages: readonly NativeChatMessage[],
  cut: NativeChatUsageLimitCut | null,
  agentName?: string
): UsageLimitDockStop | null {
  if (cut === null) {
    return null
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    for (const block of messages[index].blocks) {
      if (
        block.type === 'text' &&
        block.orcaStop === undefined &&
        block.usageLimitTurnItemId === cut.turnItemId
      ) {
        const failure = readWholeAgentSessionFailureFact(block.failure)
        if (failure?.kind !== 'usageLimitReached') {
          continue
        }
        const detail = agentSessionFailureDetailText(failure)?.trim()
        return {
          turnItemId: cut.turnItemId,
          block,
          failure,
          ...(detail ? { detail } : {})
        }
      }
    }
  }
  return usageLimitStop(cut.turnItemId, cut, agentName)
}

/** The limit an agent waits out in its open turn, as the card's stop. */
export function agentUsageLimitWait(
  messages: readonly NativeChatMessage[],
  limit: AgentSessionUsageLimit,
  agentName?: string
): UsageLimitDockStop {
  const detail = latestProviderRetryReport(messages)
  return {
    ...usageLimitStop(AGENT_WAIT_ID, limit, agentName),
    ...(detail ? { detail } : {}),
    agentContinues: true
  }
}

function usageLimitStop(
  turnItemId: string,
  cut: Pick<AgentSessionUsageLimit, 'resetsAt' | 'window'>,
  agentName: string | undefined
): UsageLimitDockStop {
  const failure: AgentSessionFailureFact = {
    kind: 'usageLimitReached',
    ...(cut.resetsAt !== undefined || cut.window
      ? {
          usageLimit: {
            ...(cut.resetsAt !== undefined ? { resetsAt: cut.resetsAt } : {}),
            ...(cut.window ? { window: cut.window } : {})
          }
        }
      : {})
  }
  const block: NativeChatTextBlock = {
    type: 'text',
    tone: 'warning',
    text: agentSessionFailureSentence(
      failure,
      'row',
      { agentName },
      sayAgentSessionFailureTranslated
    ),
    usageLimitTurnItemId: turnItemId,
    failure
  }
  return { turnItemId, block, failure }
}
