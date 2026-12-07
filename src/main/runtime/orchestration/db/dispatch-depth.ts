import { dispatchKnowledgeStamp } from './dispatch-knowledge-delegation'
import {
  dispatchKnowledgeParent,
  type DispatchKnowledgeSnapshot
} from './dispatch-knowledge-snapshot'
import type { KnowledgeMemoryFlush } from '../../../../shared/knowledge/knowledge-memory-flush'
import type { KnowledgeDelegation } from '../../../../shared/knowledge/knowledge-delegation'
import { createDispatchCreatorEvaluation } from './dispatch-creator-evaluation'
import { requireOrchestrationAdmission } from '../addressing/orchestration-admission'
import { canonicalOrcaSessionId } from '../addressing/session-lineage/canonical-orca-session-id'

import type { OrchestrationDb } from './orchestration-db'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import type { DispatchContextRow, RemoteDispatchAttachmentRow } from './orchestration-records'
import { potentiallyLiveRemoteAttachmentSql } from './federation/remote-attachment-liveness'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST
} from './row-column-lists'

export type DispatchCreatorTurnSource = NonNullable<DispatchContextRow['creator_turn_source']>

/** The system root is internal host-local coordinator code; never let callers select it to bypass depth. */
export type DispatchCreator = (
  | { kind: 'system' }
  | {
      kind: 'terminal'
      handle: string
      paneKey?: string
      /** Remote attachment matching requires the exact incarnation; local rows do not. */
      processIncarnation?: string
      /** A structured worker's bare Orca session id, recorded beside its handle. */
      orcaSessionId?: OrcaSessionId | null
      turnSource?: DispatchCreatorTurnSource
    }
  /** A structured session with no terminal handle, identified by its Orca session id alone. */
  | { kind: 'session'; orcaSessionId: OrcaSessionId; turnSource?: DispatchCreatorTurnSource }
) & {
  /** Whose work a Dispatch it creates is (`DispatchStarter`), stamped on the row once. */
  starter?: string
  knowledgeAudience?: KnowledgeDelegation
  knowledgeMemoryFlush?: KnowledgeMemoryFlush
}

/** Creator identity to persist on a new row, so depth can later tell delegation from bookkeeping. */
export function recordedCreatorIdentity(creator: DispatchCreator): {
  creatorHandle: string | null
  creatorPaneKey: string | null
  creatorOrcaSessionId: OrcaSessionId | null
  creatorTurnSource: DispatchCreatorTurnSource | null
  creatorStarter: string | null
} {
  const creatorStarter = creator.starter ?? null
  if (creator.kind === 'system') {
    return {
      creatorHandle: null,
      creatorPaneKey: null,
      creatorOrcaSessionId: null,
      creatorTurnSource: null,
      creatorStarter
    }
  }
  const creatorTurnSource = creator.turnSource ?? null
  if (creator.kind === 'session') {
    return {
      creatorHandle: null,
      creatorPaneKey: null,
      creatorOrcaSessionId: creator.orcaSessionId,
      creatorTurnSource,
      creatorStarter
    }
  }
  return {
    creatorHandle: creator.handle,
    creatorPaneKey: creator.paneKey ?? null,
    creatorOrcaSessionId: creator.orcaSessionId ?? null,
    creatorTurnSource,
    creatorStarter
  }
}

export type RecordedCreatorIdentity = ReturnType<typeof recordedCreatorIdentity>

export type CreatorTurnSourcePredecessor = {
  creator_handle: string | null
  creator_orca_session_id: string | null
  creator_turn_source: DispatchCreatorTurnSource | null
}

function sameCreatorParty(
  creator: Pick<RecordedCreatorIdentity, 'creatorHandle' | 'creatorOrcaSessionId'>,
  predecessor: Pick<CreatorTurnSourcePredecessor, 'creator_handle' | 'creator_orca_session_id'>
): boolean {
  if (creator.creatorOrcaSessionId && predecessor.creator_orca_session_id) {
    if (!isOrcaSessionId(predecessor.creator_orca_session_id)) {
      return false
    }
    return (
      canonicalOrcaSessionId(creator.creatorOrcaSessionId) ===
      canonicalOrcaSessionId(predecessor.creator_orca_session_id)
    )
  }
  return Boolean(creator.creatorHandle && creator.creatorHandle === predecessor.creator_handle)
}

/** A same-creator retry or follow-up keeps `'connector'` when the current turn has no source of its own. */
export function inheritConnectorTurnSource(
  creator: RecordedCreatorIdentity,
  predecessors: readonly (CreatorTurnSourcePredecessor | undefined)[]
): RecordedCreatorIdentity {
  if (creator.creatorTurnSource !== null) {
    return creator
  }
  const inherited = predecessors.some(
    (earlier) => earlier?.creator_turn_source === 'connector' && sameCreatorParty(creator, earlier)
  )
  return inherited ? { ...creator, creatorTurnSource: 'connector' } : creator
}

/** The live Dispatch this creator is itself working on, found the way its identity is recorded. */
function findActiveDispatchForCreator(
  this: OrchestrationDb,
  creator: Exclude<DispatchCreator, { kind: 'system' }>
): DispatchContextRow | undefined {
  if (creator.kind === 'terminal') {
    return this.findActiveDispatchForAssignee(creator.handle, creator.paneKey)
  }
  const row = this.db
    .prepare(
      `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST} FROM dispatch_contexts
       WHERE assignee_orca_session_id = ? AND status IN ('pending', 'dispatched')
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(creator.orcaSessionId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned complete Dispatch projection returns one Dispatch row or undefined; the adapter exposes unknown.
  return row as DispatchContextRow | undefined
}

/** Match pane and exact incarnation; stored remote handles can lag a remint. */
function findPotentiallyLiveAttachmentsForCreator(
  this: OrchestrationDb,
  creator: Extract<DispatchCreator, { kind: 'terminal' }>
): RemoteDispatchAttachmentRow[] {
  if (!creator.paneKey || !creator.processIncarnation) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
  const rows = this.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
       WHERE process_incarnation = ?
         AND pane_key IS NOT NULL
         AND ${potentiallyLiveRemoteAttachmentSql()}`
    )
    .all(creator.processIncarnation) as RemoteDispatchAttachmentRow[]

  return rows
}

/** Whether the creator's own live Dispatch starts its workers as chats: the row depth reads, one indexed lookup. */
export function creatorStartsChatWorkers(this: OrchestrationDb, creator: DispatchCreator): boolean {
  return (
    creator.kind !== 'system' &&
    findActiveDispatchForCreator.call(this, creator)?.chat_lineage === 1
  )
}

export function resolveCreatorDepth(this: OrchestrationDb, creator: DispatchCreator): number {
  return (
    requireOrchestrationAdmission(
      liveDispatchCreatorEvaluation(this, creator).childDepth(Infinity)
    ) - 1
  )
}
export function resolveCreatorDispatchId(
  this: OrchestrationDb,
  creator: DispatchCreator
): string | null {
  return requireOrchestrationAdmission(liveDispatchCreatorEvaluation(this, creator).creatorId())
}
export function resolveChildDispatchDepth(
  this: OrchestrationDb,
  creator: DispatchCreator,
  maxDepth: number
): number {
  return requireOrchestrationAdmission(
    liveDispatchCreatorEvaluation(this, creator).childDepth(maxDepth)
  )
}
export function liveDispatchCreatorEvaluation(db: OrchestrationDb, creator: DispatchCreator) {
  return createDispatchCreatorEvaluation(creator, {
    local: () =>
      creator.kind === 'system' ? undefined : findActiveDispatchForCreator.call(db, creator),
    remote: () =>
      creator.kind === 'terminal' ? findPotentiallyLiveAttachmentsForCreator.call(db, creator) : []
  })
}

export function prepareDispatchCreation(
  db: OrchestrationDb,
  params: {
    creator: DispatchCreator
    maxDepth: number
    retryOf?: string
    followUpOf?: string
  }
) {
  const evaluation = liveDispatchCreatorEvaluation(db, params.creator)
  const depth = requireOrchestrationAdmission(evaluation.childDepth(params.maxDepth))
  const creatorDispatchId = requireOrchestrationAdmission(evaluation.creatorId())
  const parent = dispatchKnowledgeParent(requireOrchestrationAdmission(evaluation.parent()))
  return {
    depth,
    creatorDispatchId,
    knowledge: (previous?: DispatchKnowledgeSnapshot) =>
      dispatchKnowledgeStamp({
        creator: params.creator,
        parent,
        previous,
        continues: Boolean(params.retryOf ?? params.followUpOf)
      })
  }
}

export type DispatchDepthMethods = {
  creatorStartsChatWorkers: typeof creatorStartsChatWorkers
  resolveCreatorDepth: typeof resolveCreatorDepth
  resolveCreatorDispatchId: typeof resolveCreatorDispatchId
  resolveChildDispatchDepth: typeof resolveChildDispatchDepth
}

export function attachDispatchDepth(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    creatorStartsChatWorkers,
    resolveCreatorDepth,
    resolveCreatorDispatchId,
    resolveChildDispatchDepth
  })
}
