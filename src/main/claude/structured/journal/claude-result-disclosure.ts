import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { ClaudeStopCheck } from '../../claude-stop-readings'
import {
  claudeProviderFrameKind,
  isSettledClaudeResultKind,
  type claudeResultFailure
} from '../launch/claude-structured-provider-fallback'
import { claudeFrameParentRef } from '../turns/claude-turn-opening'
import type { ClaudeJournalTranslatorDeps } from './claude-journal-translator-contract'
import type { ClaudeMessageJournalContext } from './claude-message-journaling'
import type { ClaudeUsageLimitEvidence } from './claude-usage-limits'

type ClaudeResultDisclosureContext = Pick<
  ClaudeMessageJournalContext,
  'assistantFailures' | 'providerFallback' | 'corrections'
> &
  Pick<ClaudeJournalTranslatorDeps, 'acceptStartupFailure'>

/** The open turn as it stood when the result arrived; settling clears it. */
export type ClaudeEndingTurn = Readonly<{
  /** Null for a child's result, which ends no turn. */
  id: string | null
  scope: AgentJournalTurnScope
  identity: AgentJournalItemIdentity | null
  startedAt: number | null
  usageLimitEvidence: ClaudeUsageLimitEvidence | null
}>

const namesClaudeInput = (value: unknown): boolean => typeof value === 'string' && value !== ''

/** Input it answered (receipts, a resumed turn) or model round-trips mean the result is a turn's own. */
function claudeResultShowsTurnWork(message: Record<string, unknown>): boolean {
  return (
    namesClaudeInput(message.user_message_uuid) ||
    (Array.isArray(message.user_message_uuids) &&
      message.user_message_uuids.some(namesClaudeInput)) ||
    namesClaudeInput(message.resume_reason) ||
    (typeof message.num_turns === 'number' && message.num_turns > 0)
  )
}

/** Decide before settling the turn so a compaction detail can defer to a visible result. */
export function prepareClaudeResultDisclosure(
  {
    assistantFailures,
    acceptStartupFailure,
    providerFallback,
    corrections
  }: ClaudeResultDisclosureContext,
  message: Record<string, unknown>,
  result: {
    ending: ClaudeEndingTurn
    settlesTurn: boolean
    failure: ReturnType<typeof claudeResultFailure>
    usageLimit: ReturnType<ClaudeMessageJournalContext['usageLimits']['result']>
    terminalShown: boolean
    stopCheck: ClaudeStopCheck | null
  }
): ((contextFull: ReturnType<typeof claudeResultFailure>) => boolean) | undefined {
  const { ending, settlesTurn, failure, usageLimit, terminalShown, stopCheck } = result
  const kind = claudeProviderFrameKind(message)
  const settledKind = isSettledClaudeResultKind(kind)
  if (terminalShown && (!stopCheck || settledKind)) {
    return
  }
  if (assistantFailures.resultAlreadyShown(message) || (!failure && settledKind)) {
    return
  }
  // Only a still-starting acquisition that fails its open with this failure may take over its row.
  if (
    failure &&
    settlesTurn &&
    ending.identity === null &&
    !usageLimit &&
    !claudeResultShowsTurnWork(message) &&
    acceptStartupFailure?.(message) === true
  ) {
    return
  }
  return (contextFull) =>
    providerFallback.append(
      kind,
      message,
      usageLimit ?? contextFull?.display ?? failure?.display,
      undefined,
      { reportsFailure: failure !== null },
      settlesTurn
        ? () => ({ turnScope: ending.scope })
        : corrections.stampFor(claudeFrameParentRef(message)),
      // Stopped, a known result kind needs no row; an unknown one keeps its plain disclosure.
      stopCheck && failure
        ? {
            check: stopCheck,
            ...(terminalShown ? { ran: null } : {}),
            stopped: settledKind ? null : { options: { reportsFailure: false } }
          }
        : undefined
    )
}
