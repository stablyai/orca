import { useEffect, useMemo, useRef } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { dispatchWasWithdrawn } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionCommandItemIds } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { structuredAgentSessionDeliveryNotices } from './structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'
import { useStructuredAgentSessionStartFailureFacts } from '../../../messages/notices/use-structured-agent-session-start-failure-facts'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { AgentSessionFailureFact } from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { rowsBesideStreamedText } from '../../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { useBlockedMailRetry, type BlockedMailRetryHost } from './use-blocked-mail-retry'
import { orchestrationMailNotice } from '../../../../../../../shared/agent-session/journal/agent-session-message-source'

/** The structured chat's delivery notices, by the message id each row renders under. */
export function useStructuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  journalItems: readonly AgentJournalRenderItem[]
  agentName: string
  startFailures?: readonly AgentSessionFailureFact[]
  /** A shared agent's held messages' own lines, by the same row ids. */
  heldNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>
  /** The chat's host, which may retry mail the chat refused to start for. */
  retryHost?: BlockedMailRetryHost
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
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
  const commandItemIds = useItemIds(
    args.journalItems,
    hasRejected,
    structuredAgentSessionCommandItemIds
  )
  const retryBlockedMail = useBlockedMailRetry(args.retryHost)
  const mailItemIds = useItemIds(
    args.journalItems,
    hasRejected && !!retryBlockedMail,
    mailItemIdsOf
  )
  const held = args.heldNotices
  const own = useMemo(
    () =>
      structuredAgentSessionDeliveryNotices({
        pending,
        submissions,
        agentName,
        startFailures,
        commandItemIds,
        mailItemIds,
        retryBlockedMail
      }),
    [pending, submissions, agentName, startFailures, commandItemIds, mailItemIds, retryBlockedMail]
  )
  const notices = useMemo(() => (held?.size ? new Map([...held, ...own]) : own), [own, held])
  // Reuse unchanged notices/maps across submission batches to avoid rerendering rows.
  const previousRef = useRef(notices)
  const stable = sameNoticesKept(previousRef.current, notices)
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

const NO_ITEM_IDS: ReadonlySet<string> = new Set()

function mailItemIdsOf(items: readonly AgentJournalRenderItem[]): Set<string> {
  return new Set(
    items
      .filter((item) => item.body.kind === 'message' && orchestrationMailNotice(item.body.from))
      .map((item) => item.itemId)
  )
}

/** Read row IDs only while enabled; retain unchanged sets through streaming. */
function useItemIds(
  items: readonly AgentJournalRenderItem[],
  enabled: boolean,
  select: (rows: readonly AgentJournalRenderItem[]) => Set<string>
): ReadonlySet<string> {
  const rows = rowsBesideStreamedText(items)
  const ids = useMemo(() => (enabled ? select(rows) : NO_ITEM_IDS), [enabled, rows, select])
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
function sameNoticesKept(
  previous: ReadonlyMap<string, NativeChatDeliveryNotice>,
  next: ReadonlyMap<string, NativeChatDeliveryNotice>
): ReadonlyMap<string, NativeChatDeliveryNotice> {
  if (previous === next) {
    return next
  }
  let allKept = previous.size === next.size
  const kept = new Map<string, NativeChatDeliveryNotice>()
  for (const [id, notice] of next) {
    const before = previous.get(id)
    const same =
      before !== undefined &&
      before.sending === notice.sending &&
      before.targetAgent === notice.targetAgent &&
      before.text === notice.text &&
      before.failureKind === notice.failureKind &&
      before.signIn?.agentName === notice.signIn?.agentName &&
      before.signIn?.account === notice.signIn?.account &&
      before.waiting === notice.waiting &&
      before.blockedMail?.key === notice.blockedMail?.key &&
      (before.onRetry === undefined) === (notice.onRetry === undefined) &&
      (before.onSendAgain === undefined) === (notice.onSendAgain === undefined) &&
      (before.onDismiss === undefined) === (notice.onDismiss === undefined)
    allKept &&= same
    kept.set(id, same ? before : notice)
  }
  return allKept ? previous : kept
}
