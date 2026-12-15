import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ResumeCandidate, ResumeFailure } from '../tree/native-chat-resume-on-restart-grouping'
import { resumeFailureRetryable } from '../failures/native-chat-resume-failure-guidance'
export type HostOfferRead = {
  candidates: readonly ResumeCandidate[]
  failed: readonly ResumeFailure[]
  available: boolean
}

/** The host's answer as this side understands it. `failed` is optional on the wire: an older host
 *  never sends it, and its absence means nothing to show, not an invalid answer. */
export type HostOfferPayload = { sessions?: unknown; failed?: unknown }

export function failedFrom(payload: HostOfferPayload): ResumeFailure[] {
  // SAFETY: the host is the single writer of this shape; a malformed row is a host bug, not input.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above.
  return Array.isArray(payload.failed) ? (payload.failed as ResumeFailure[]) : []
}
export type NativeChatRestartOffer = Readonly<{
  candidates: readonly ResumeCandidate[]
  /** Acted-on offers whose agent did not carry on, as the host still records them. */
  failed: readonly ResumeFailure[]
  /** Stamped when the list arrived. Row ages read against this rather than a render-time
   *  `Date.now()`, so they stay stable across re-renders and the render stays pure. */
  listedAt: number
}>

export const EMPTY: NativeChatRestartOffer = { candidates: [], failed: [], listedAt: 0 }

export function restartOfferOnTarget(
  answer: NativeChatRestartOffer,
  target: RuntimeClientTarget
): NativeChatRestartOffer {
  if (target.kind === 'local') {
    return answer
  }
  const onThisHost = <T extends ResumeCandidate>(rows: readonly T[]): T[] =>
    rows.map((row) => ({ ...row, executionHostId: executionHostIdForStructuredTarget(target) }))
  return { ...answer, candidates: onThisHost(answer.candidates), failed: onThisHost(answer.failed) }
}

/** What a person's resume can send: offers, and failures a retry could help (the toast's rule). A
 *  failure a retry cannot help, such as one that may have continued, wins over any other row. */
export function resumableRows(offer: NativeChatRestartOffer) {
  const blocked = new Set(
    offer.failed.filter((row) => !resumeFailureRetryable(row)).map((row) => row.sessionId)
  )
  const rows = [...offer.candidates, ...offer.failed].filter((row) => !blocked.has(row.sessionId))
  return new Map(rows.map((row) => [row.sessionId, row]))
}

/** Overlapping actions answer with host snapshots taken at different moments, so an older one could
 *  bring back a chat a newer one settled. Each such answer moves only its own chats; the rest keep
 *  what is shown until a host read made once no action is in flight. */
export function restartAnswerFor(
  shown: NativeChatRestartOffer,
  answer: NativeChatRestartOffer,
  selection: ReadonlySet<string>
): NativeChatRestartOffer {
  const mine = (row: { sessionId: string }) => selection.has(row.sessionId)
  const others = (row: { sessionId: string }) => !mine(row)
  return {
    candidates: [...shown.candidates.filter(others), ...answer.candidates.filter(mine)],
    failed: [...shown.failed.filter(others), ...answer.failed.filter(mine)],
    listedAt: answer.listedAt
  }
}

/** Missing methods settle quietly; transport failures leave discovery unsettled. */
export async function readRestartHostOffer(target: RuntimeClientTarget): Promise<HostOfferRead> {
  try {
    const offered = await callStructuredAgentSession<HostOfferPayload>(
      target,
      'agentSession.restartResumable'
    )
    if (!Array.isArray(offered.sessions)) {
      throw new Error('agent_session_restart_offer_invalid')
    }
    return { candidates: offered.sessions, failed: failedFrom(offered), available: true }
  } catch (error) {
    return {
      candidates: [],
      failed: [],
      available: error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
    }
  }
}

/** The chats the host's own launch continuation took, once it has reserved them.
 *  `unsupported`: an older host leaves continuing to this client. */
export async function readRestartHostLaunchTaken(
  target: RuntimeClientTarget
): Promise<readonly ResumeCandidate[] | 'unsupported'> {
  try {
    const answer = await callStructuredAgentSession<{ sessions?: unknown }>(
      target,
      'agentSession.restartLaunchSettled',
      { until: 'taken' }
    )
    // SAFETY: the host is the single writer of these rows, as for restartResumable.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above.
    return Array.isArray(answer.sessions) ? (answer.sessions as ResumeCandidate[]) : []
  } catch (error) {
    // Any other failure still comes from a host that continues on its own; continuing here too would repeat it.
    return error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
      ? 'unsupported'
      : []
  }
}

export async function dismissRestartHostOffer(
  target: RuntimeClientTarget,
  sessionIds?: readonly string[]
): Promise<NativeChatRestartOffer | null> {
  const result = await callStructuredAgentSession<HostOfferPayload>(
    target,
    'agentSession.restartResumableDismiss',
    sessionIds ? { sessionIds: [...sessionIds] } : {}
  )
  return Array.isArray(result.sessions)
    ? { candidates: result.sessions, failed: failedFrom(result), listedAt: Date.now() }
    : null
}
