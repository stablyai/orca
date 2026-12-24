import {
  type AgentSessionHistoryDirection,
  type AgentSessionSubagentRosterEntry,
  AGENT_SESSION_HISTORY_DEFAULT_LIMIT,
  AGENT_SESSION_HISTORY_MAX_LIMIT
} from '../../../../../shared/agent-session/agent-session-wire'
import {
  agentJournalSubmissionKey,
  boundJournalKeyComponent
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTypedBy } from '../../../../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import { agentSessionHostStatusBody } from '../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { isSubagentBlock } from '../../../../../shared/native-chat/native-chat-types'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'

export const AGENT_SESSION_HISTORY_MAX_PAGE_BYTES = REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES / 2

const HISTORY_PAGE_ENVELOPE_RESERVE_BYTES = 64 * 1024

export const HISTORY_PAGE_CONTENT_BUDGET_BYTES =
  AGENT_SESSION_HISTORY_MAX_PAGE_BYTES - HISTORY_PAGE_ENVELOPE_RESERVE_BYTES

/** Initial tail/hydration window byte cap so opening a huge chat stays bounded and fast. */
export const INITIAL_HISTORY_PAGE_CONTENT_BUDGET_BYTES = 1024 * 1024

/** Reserve bridge/envelope metadata separately from row content. */
const FRAME_METADATA_CEILING_BYTES = 64 * 1024

export const BOUNDED_FRAME_CONTENT_BUDGET_BYTES =
  MOBILE_BRIDGE_MAX_FRAME_BYTES - FRAME_METADATA_CEILING_BYTES

/** Count removal IDs and submissions alongside the exact items sent to a reader. */
export function historyContentBytes(
  items: readonly HistoryItemForm[],
  removedItemIds: readonly string[],
  submissionBytes: ReadonlyMap<string, number>
): number {
  return (
    items.reduce(
      (total, { item, bytes }) => total + bytes + (submissionBytes.get(item.itemId) ?? 0),
      0
    ) +
    removedItemIds.reduce(
      (total, itemId) => total + Buffer.byteLength(JSON.stringify(itemId), 'utf8') + 1,
      0
    )
  )
}

// Snapshot arrays change with submissions, so cache serialization once per paged snapshot.
const bytesBySubmissions = new WeakMap<
  readonly AgentJournalSubmission[],
  ReadonlyMap<string, number>
>()

export function submissionBytesByItemId(
  submissions: readonly AgentJournalSubmission[]
): ReadonlyMap<string, number> {
  const cached = bytesBySubmissions.get(submissions)
  if (cached) {
    return cached
  }
  const bytes = new Map(
    submissions.map((submission) => [
      agentJournalSubmissionKey(submission.clientMessageId),
      Buffer.byteLength(JSON.stringify(submission), 'utf8')
    ])
  )
  bytesBySubmissions.set(submissions, bytes)
  return bytes
}

export function oversizedHistoryItem(
  item: Omit<AgentJournalRenderItem, 'body'> & { body?: AgentJournalRenderItem['body'] },
  metadata?: {
    originalBytes: number
    typedBy?: AgentJournalTypedBy
    typedByOmitted?: true
  },
  options?: {
    omitProviderParentRef?: boolean
  }
): AgentJournalRenderItem {
  const previous =
    item.body?.kind === 'status' && item.body.presentation === 'history-item-too-large'
      ? item.body
      : undefined
  const typedBy =
    metadata?.typedBy ??
    previous?.typedBy ??
    (item.body?.kind === 'message' ? item.body.typedBy : undefined)
  const originalBytes =
    metadata?.originalBytes ??
    previous?.originalBytes ??
    (item.shortened ? undefined : Buffer.byteLength(JSON.stringify(item), 'utf8'))
  const body = {
    ...agentSessionHostStatusBody('history-item-too-large'),
    ...(originalBytes === undefined ? {} : { originalBytes })
  }
  const marker = {
    ...item,
    itemId: boundJournalKeyComponent(item.itemId),
    shortened: true as const
  }
  const measuredMarker = options?.omitProviderParentRef
    ? (({ providerParentRef: _provenance, ...rest }) => rest)(marker)
    : marker
  // Keep the fallback small enough for a bounded mobile frame.
  const provenanceFits =
    typedBy &&
    Buffer.byteLength(JSON.stringify({ ...measuredMarker, body: { ...body, typedBy } }), 'utf8') <=
      BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 8
  return {
    ...marker,
    body: {
      ...body,
      ...(typedBy
        ? provenanceFits
          ? { typedBy }
          : { typedByOmitted: true as const }
        : metadata?.typedByOmitted || previous?.typedByOmitted
          ? { typedByOmitted: true as const }
          : {})
    }
  }
}

export type HistoryItemForm = {
  item: AgentJournalRenderItem
  bytes: number
}

export function measureHistoryItem(item: AgentJournalRenderItem): HistoryItemForm {
  return { item, bytes: Buffer.byteLength(JSON.stringify(item), 'utf8') }
}

/** Measure pages in the exact form sent to each reader. */
export type HistoryReader = {
  form: (item: AgentJournalRenderItem) => HistoryItemForm
  wireForm?: 'client' | 'bounded'
  budgetBytes: number
  /** Aborts when nobody will read the page; a read still waiting for a reader is withdrawn. */
  signal?: AbortSignal
  /** Forward reads project touched identities; cold reads include retained sources before bounds. */
  snapshot?: (
    journal: AgentSessionJournal,
    snapshot?: AgentJournalSnapshot,
    touched?: Set<string>
  ) => AgentJournalSnapshot | Promise<AgentJournalSnapshot>
  queueSourceIds?: (
    journal: AgentSessionJournal,
    messageId: string
  ) => readonly string[] | Promise<readonly string[]>
}

export function resolveHistoryLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return AGENT_SESSION_HISTORY_DEFAULT_LIMIT
  }
  return Math.min(AGENT_SESSION_HISTORY_MAX_LIMIT, Math.max(1, Math.floor(limit)))
}

export function isSubagentRow(item: AgentJournalRenderItem): boolean {
  return item.body.kind === 'message' && item.body.blocks.some(isSubagentBlock)
}

export type HistoryPageInput = {
  snapshot: AgentJournalSnapshot
  submissions?: AgentJournalSnapshot['submissions']
  direction: AgentSessionHistoryDirection
  items: AgentJournalRenderItem[]
  removedItemIds?: string[]
  hasOlder: boolean
  hasNewer: boolean
  fallbackCursor: AgentJournalCursor
  nextCursor: AgentJournalCursor | undefined
  fence?: number
  subagentRoster?: AgentSessionSubagentRosterEntry[]
}
