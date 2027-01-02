import { useEffect, useMemo, useRef } from 'react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { dispatchWasWithdrawn } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionCommandItemIds } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { structuredAgentSessionDeliveryNotices } from './structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { useStructuredAgentSessionStartFailureFacts } from '../../../messages/notices/use-structured-agent-session-start-failure-facts'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'

/** The structured chat's delivery notices, by the message id each row renders under. */
export function useStructuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  journalItems: readonly AgentJournalRenderItem[]
  agentName: string
  executionHostId?: string
  startFailures?: readonly AgentSessionFailureFact[]
  /** A shared agent's held messages' own lines, by the same row ids. */
  heldNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, executionHostId, pending, submissions } = args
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
  const held = args.heldNotices
  const languageRevision = useUiLanguageRevision()
  const agentsVersion = useHostStructuredAgentsVersion()
  const own = useMemo(
    () =>
      recomputeOn([languageRevision, agentsVersion], () =>
        structuredAgentSessionDeliveryNotices({
          pending,
          submissions,
          agentName,
          executionHostId,
          startFailures,
          commandItemIds
        })
      ),
    [
      pending,
      submissions,
      agentName,
      executionHostId,
      startFailures,
      commandItemIds,
      languageRevision,
      agentsVersion
    ]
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
      (before.onRetry === undefined) === (notice.onRetry === undefined) &&
      (before.onSendAgain === undefined) === (notice.onSendAgain === undefined) &&
      (before.onDismiss === undefined) === (notice.onDismiss === undefined)
    allKept &&= same
    kept.set(id, same ? before : notice)
  }
  return allKept ? previous : kept
}
