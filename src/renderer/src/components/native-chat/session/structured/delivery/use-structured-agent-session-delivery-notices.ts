import { useEffect, useMemo, useRef } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { dispatchWasWithdrawn } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionCommandItemIds } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  structuredAgentSessionDeliveryNotices,
  structuredAgentSessionStalledTurnNotices,
  type NativeChatDeliveryNoticeMap
} from './structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'
import { useStructuredAgentSessionStartFailureFacts } from '../../../messages/notices/use-structured-agent-session-start-failure-facts'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { AgentSessionFailureFact } from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { rowsBesideStreamedText } from '../../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

/** The structured chat's delivery notices, by the message id each row renders under. */
export function useStructuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  journalItems: readonly AgentJournalRenderItem[]
  agentName: string
  startFailures?: readonly AgentSessionFailureFact[]
}): NativeChatDeliveryNoticeMap {
  const { agentName, pending, submissions } = args
  // Only rejection wording needs journal items; pending delivery comes from submissions alone.
  const hasRejected = submissions.some(
    (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
  )
  const loadedFailures = useStructuredAgentSessionStartFailureFacts(
    args.journalItems,
    hasRejected && args.startFailures === undefined,
    submissions
  )
  const startFailures = args.startFailures ?? loadedFailures
  const commandItemIds = useCommandItemIds(args.journalItems, hasRejected)
  const stalledTurnNotices = useMemo(
    () => structuredAgentSessionStalledTurnNotices(submissions, agentName),
    [submissions, agentName]
  )
  const notices = useMemo(
    () =>
      structuredAgentSessionDeliveryNotices({
        pending,
        submissions,
        agentName,
        startFailures,
        commandItemIds,
        stalledTurnNotices
      }),
    [pending, submissions, agentName, startFailures, commandItemIds, stalledTurnNotices]
  )
  // Reuse unchanged notices/maps across submission batches without rescanning unchanged raw maps.
  const previousRef = useRef<StabilizedDeliveryNotices | null>(null)
  const stable = stabilizeDeliveryNotices(previousRef.current, notices)
  useEffect(() => {
    previousRef.current = { raw: notices, stable }
  }, [notices, stable])
  return stable
}

export type StabilizedDeliveryNotices = {
  raw: NativeChatDeliveryNoticeMap
  stable: NativeChatDeliveryNoticeMap
}

/** Process each raw notice-map identity once so unchanged renders do zero entry visits. */
export function stabilizeDeliveryNotices(
  previous: StabilizedDeliveryNotices | null,
  notices: NativeChatDeliveryNoticeMap
): NativeChatDeliveryNoticeMap {
  if (previous !== null && previous.raw === notices) {
    return previous.stable
  }
  return sameNoticesKept(previous?.stable ?? notices, notices)
}

const NO_COMMANDS: ReadonlySet<string> = new Set()

/** Read command IDs only while enabled; retain unchanged sets through streaming. */
function useCommandItemIds(
  items: readonly AgentJournalRenderItem[],
  enabled: boolean
): ReadonlySet<string> {
  const rows = rowsBesideStreamedText(items)
  const ids = useMemo(
    () => (enabled ? structuredAgentSessionCommandItemIds(rows) : NO_COMMANDS),
    [enabled, rows]
  )
  const previousRef = useRef(ids)
  const previous = previousRef.current
  const stable = sameIds(previous, ids) ? previous : ids
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

// The memo holds while only a reply streams, so the same set skips comparing its ids.
function sameIds(previous: ReadonlySet<string>, ids: ReadonlySet<string>): boolean {
  return (
    previous === ids || (previous.size === ids.size && [...ids].every((id) => previous.has(id)))
  )
}

/** Reuse equivalent prior notices and the whole prior map when every entry matches. */
export function sameNoticesKept(
  previous: NativeChatDeliveryNoticeMap,
  next: NativeChatDeliveryNoticeMap
): NativeChatDeliveryNoticeMap {
  if (previous === next) {
    return next
  }
  let allKept = previous.size === next.size && previous.hasSending === next.hasSending
  const kept = new Map<string, NativeChatDeliveryNotice>()
  for (const [id, notice] of next) {
    const before = previous.get(id)
    const same =
      before !== undefined &&
      before.sending === notice.sending &&
      before.text === notice.text &&
      before.detail === notice.detail &&
      before.failureKind === notice.failureKind &&
      before.signIn?.agentName === notice.signIn?.agentName &&
      before.signIn?.account === notice.signIn?.account &&
      (before.onDismiss === undefined) === (notice.onDismiss === undefined)
    allKept &&= same
    kept.set(id, same ? before : notice)
  }
  return allKept ? previous : Object.assign(kept, { hasSending: next.hasSending })
}
