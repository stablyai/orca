import { readForkMarker } from '../history/agent-session-fork-marker'
import { structuredAgentSessionOwnerStatus } from '../../host/structured-agent-session-owner-status'
import type { AgentSessionCurrentRequestsRead } from '../../../../../shared/agent-session/requests/agent-session-current-requests-wire'
import { readCurrentRequestsPiece } from '../../observations/agent-session-current-requests'
import type {
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult
} from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionBackgroundTaskState } from '../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { structuredChildWorkLegacyTasks } from '../../../../../shared/agent-session/background-tasks/structured-agent-session-child-work-legacy'
import {
  finishedChildWork,
  structuredRunningChildWork
} from '../../../../../shared/agent-status/child-work/agent-child-work-listing'
import { readStructuredAgentSessionHistoryResult } from '../history/structured-agent-session-history-result'
import { captureJournalFrame, captureRequestFrame } from './agent-session-subscriber-frame-capture'
import type { StructuredAgentSessionClientDelivery } from './structured-agent-session-client-delivery'
import type { AgentSessionHistoryScope } from '../history/agent-session-history-page'
import type { HistoryReader } from '../history/agent-session-history-page-bounds'
import type { AgentSessionSubscribers } from './structured-agent-session-subscribers'
import type { AgentSessionSubscribeInput } from './agent-session-subscribe-input'
import type { StructuredAgentSessionConversations } from '../../host/structured-agent-session-conversations'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../../host/structured-agent-session-provider-child'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../history/agent-session-history-page-bounds'
import {
  commandDetailsAvailableEqual,
  commandDetailTupleOf,
  type AgentSessionCommandDetailTuple
} from '#shared/agent-session/background-tasks/agent-session-command-details'
import type { StructuredCommandDetailRecord } from '../../observations/structured-agent-session-status-ownership'
import { eligibleStructuredCommandDetail } from '../../command-details/structured-command-detail-eligibility'
import type { BackgroundTaskLaneRead } from './agent-session-subscriber-frame-fields'

const FINISHED_AGENT_RETENTION_MS = 4 * 60 * 60_000

/** Derive modern/legacy rosters from child records; null hides the strip only when no known/unlisted work remains. */
export class StructuredAgentSessionBackgroundTaskChannel {
  constructor(
    private readonly deps: StructuredAgentSessionHostDeps,
    private readonly sessions: StructuredAgentSessionConversations,
    private readonly subscribers: AgentSessionSubscribers,
    /** Open at rest without starting an agent. */
    private readonly conversation: (
      sessionId: string
    ) => Promise<StructuredAgentSessionHostSession>,
    private readonly currentWork: StructuredAgentSessionClientDelivery['readCurrentWork'],
    private readonly childWork: {
      readChildWork: (sessionId: string) => AgentChildWorkView[] | undefined
      childWorkIncomplete?: (sessionId: string) => boolean
      lastSendAt?: (sessionId: string) => number | undefined
      readCommandDetail?: (
        sessionId: string,
        childWorkId: string
      ) => StructuredCommandDetailRecord | null
    },
    private readonly shutdownSignal?: () => AbortSignal
  ) {
    subscribers.hooks.readBackgroundTaskLane = this.laneRead
    this.stopRecordWakes = deps.store.onRecordsChanged?.(this.recordsChanged) ?? (() => {})
  }

  private readonly expirations = new Map<string, { at: number; timer: NodeJS.Timeout }>()
  private disposed = false
  private readonly stopRecordWakes: () => void

  /** Owner, lease and handle commits can withdraw an open command's authority with no child or
   *  journal event: wake the readers holding credit for it. */
  private readonly recordsChanged = (sessionIds: readonly string[]): void => {
    for (const sessionId of sessionIds) {
      this.publish(sessionId, true)
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopRecordWakes()
    for (const { timer } of this.expirations.values()) {
      clearTimeout(timer)
    }
    this.expirations.clear()
  }

  private visibleFinishedRuns(
    sessionId: string,
    finished: AgentChildWorkView[],
    retained = false
  ): AgentChildWorkView[] {
    const scheduled = this.expirations.get(sessionId)
    if (!finished.length && !scheduled) {
      return finished
    }
    const now = this.deps.now?.() ?? Date.now()
    let next = Infinity
    const visible = finished.filter((view) => {
      if (view.kind !== 'agent' || view.workflow) {
        return true
      }
      const at = (view.settledAt ?? view.observedAt) + FINISHED_AGENT_RETENTION_MS
      if (at <= now) {
        return false
      }
      next = Math.min(next, at)
      return true
    })

    // Each evicted reader may retain a different subset. Keep the earliest deadline.
    if (scheduled && (scheduled.at === next || (retained && scheduled.at < next))) {
      return visible
    }
    if (scheduled) {
      clearTimeout(scheduled.timer)
      this.expirations.delete(sessionId)
    }
    if (!this.disposed && Number.isFinite(next)) {
      const timer = setTimeout(
        () => {
          this.expirations.delete(sessionId)
          this.subscribers.republishBackgroundTasks(sessionId)
        },
        Math.min(next - now, FINISHED_AGENT_RETENTION_MS)
      )
      timer.unref()
      this.expirations.set(sessionId, { at: next, timer })
    }
    return visible
  }

  private readChildWork(sessionId: string): AgentChildWorkView[] | undefined {
    return this.childWork.readChildWork(sessionId)
  }

  private childWorkIncomplete(sessionId: string): boolean {
    return this.childWork.childWorkIncomplete?.(sessionId) ?? false
  }

  handoffStatus = (sessionId: string) => structuredAgentSessionOwnerStatus(this.deps, sessionId)

  forkBoundary = async (
    sessionId: string,
    itemId: string,
    inheritedAnchor: string | undefined,
    compareSubmissions: boolean
  ) =>
    (await this.conversation(sessionId)).journal.reads.forkBoundary(
      itemId,
      inheritedAnchor,
      compareSubmissions
    )

  savedContent = async (sessionId: string) =>
    (await this.conversation(sessionId)).journal.reads.savedContent()

  historyItem = async (sessionId: string, itemId: string) =>
    (await this.conversation(sessionId)).journal.reads.itemDetail(itemId)

  conversationOutline = async (sessionId: string) =>
    (await this.conversation(sessionId)).journal.reads.conversationOutline(
      HISTORY_PAGE_CONTENT_BUDGET_BYTES
    )

  async history(
    request: AgentSessionHistoryRequest,
    scope?: AgentSessionHistoryScope,
    reader?: HistoryReader,
    replaceNormalizedHistory = true
  ): Promise<AgentSessionHistoryResult> {
    const journal = (await this.conversation(request.sessionId)).journal
    const { result, queue: captured } = await captureRequestFrame(
      journal,
      () =>
        readStructuredAgentSessionHistoryResult({
          journal,
          record: this.deps.store.getConversation(request.sessionId),
          forkMarker: readForkMarker(this.deps.store, request.sessionId),
          request,
          scope,
          reader,
          replaceNormalizedHistory,
          capture: (rows) =>
            captureJournalFrame(
              this.subscribers.frameHooks(request.sessionId, journal),
              request.sessionId,
              journal,
              rows
            )
        }),
      this.shutdownSignal?.()
    )
    const queue = captured?.value
    const backgroundTasks = this.read(request.sessionId)
    const hostNow = this.deps.now?.() ?? Date.now()
    return {
      ...result,
      page: {
        ...result.page,
        hostNow,
        // Client reducers give live state precedence over stale history replies.
        ...(queue !== undefined
          ? {
              queuedMessages: queue.queuedMessages,
              queuePause: queue.queuePause,
              nextQueuedMessageId: queue.nextQueuedMessageId
            }
          : {}),
        backgroundTasks
      }
    }
  }

  async currentRequests(request: AgentSessionCurrentRequestsRead) {
    await this.conversation(request.sessionId)
    const work = await this.currentWork(request.sessionId)
    if (!work) {
      throw new Error('Current requests unavailable')
    }
    return readCurrentRequestsPiece(work.requestProjection(request.sessionId), request)
  }

  async subscribe(input: AgentSessionSubscribeInput): Promise<() => void> {
    const session = await this.conversation(input.sessionId)
    return this.subscribers.open({
      ...input,
      journal: session.journal,
      fence: structuredAgentSessionConversationFence(this.deps.store, input.sessionId)
    })
  }

  /** Only expiry wakes uncredited readers after eviction. */
  publish(sessionId: string, creditedOnly = false): void {
    this.subscribers.republishBackgroundTasks(
      sessionId,
      creditedOnly || !this.sessions.get(sessionId)
    )
  }

  /** One synchronous read of fence and state, decided when the lane entry runs. */
  laneRead = (sessionId: string): BackgroundTaskLaneRead => {
    const fence = structuredAgentSessionConversationFence(this.deps.store, sessionId)
    if (this.sessions.get(sessionId)) {
      return { kind: 'roster', fence, state: this.read(sessionId) }
    }
    const detail = this.commandDetailReader(sessionId)
    return {
      kind: 'retained',
      fence,
      refresh: (state) => {
        const { commandDetailsAvailable, finishedRuns, lastSendAt, ...rows } = state
        const kept = commandDetailsAvailable?.filter((tuple) => detail(tuple) !== null)
        const visible = finishedRuns && this.visibleFinishedRuns(sessionId, finishedRuns, true)
        if (
          commandDetailsAvailableEqual(kept, commandDetailsAvailable) &&
          visible?.length === finishedRuns?.length
        ) {
          return state
        }
        if (
          !visible?.length &&
          !rows.children?.length &&
          !rows.incomplete &&
          !rows.workerDock &&
          !rows.tasks?.length &&
          !rows.settledTasks?.length
        ) {
          return null
        }
        return {
          ...rows,
          ...(visible?.length ? { finishedRuns: visible, lastSendAt } : {}),
          ...(kept?.length ? { commandDetailsAvailable: kept } : {})
        }
      }
    }
  }

  /** The exact command for one listed tuple, or null; the RPC and availability share it. */
  commandDetail(sessionId: string, tuple: AgentSessionCommandDetailTuple): string | null {
    return this.commandDetailReader(sessionId)(tuple)
  }

  /** Membership and owner authority are sampled at most once per synchronous read, on its first
   *  tuple, and reused for the rest; the next read samples again. Nothing is cached across reads. */
  private commandDetailReader(
    sessionId: string
  ): (tuple: AgentSessionCommandDetailTuple) => string | null {
    let sample:
      | Pick<
          Parameters<typeof eligibleStructuredCommandDetail>[0],
          'conversation' | 'membershipCurrent'
        >
      | undefined
    return (tuple) => {
      sample ??= {
        membershipCurrent: this.deps.sessionMembershipCurrent?.(sessionId) ?? true,
        conversation: this.deps.store.getConversation(sessionId)
      }
      return eligibleStructuredCommandDetail({
        ...sample,
        detail: this.childWork.readCommandDetail?.(sessionId, tuple.childWorkId) ?? null,
        tuple
      })
    }
  }

  private commandDetailsAvailable(
    sessionId: string,
    views: readonly AgentChildWorkView[]
  ): AgentSessionCommandDetailTuple[] {
    const detail = this.commandDetailReader(sessionId)
    return views
      .filter((view) => view.kind === 'command')
      .map(commandDetailTupleOf)
      .filter((tuple) => detail(tuple) !== null)
  }

  /** Child records define the roster even after the provider releases the session. */
  read(sessionId: string): AgentSessionBackgroundTaskState | null {
    const session = this.sessions.get(sessionId)
    const workerDock = this.deps.readWorkerDockPresence?.(sessionId)
    const all = (session && this.readChildWork(sessionId)) ?? []
    const views = structuredRunningChildWork(all)
    const finishedRuns = session ? this.visibleFinishedRuns(sessionId, finishedChildWork(all)) : []
    const lastSendAt = this.childWork.lastSendAt?.(sessionId)
    // Untracked work still needs a visible Stop.
    const incomplete = this.childWorkIncomplete(sessionId)
    if (
      !session ||
      (views.length === 0 && finishedRuns.length === 0 && !incomplete && !workerDock)
    ) {
      return null
    }
    const stops = this.deps.adapter.backgroundTaskStops?.(sessionId)
    const { tasks, settledTasks } = structuredChildWorkLegacyTasks(views, session.params.provider)
    const commandDetailsAvailable = this.commandDetailsAvailable(sessionId, views)
    return {
      state: 'monitoring',
      ...(workerDock ? { workerDock } : {}),
      ...(tasks ? { tasks } : {}),
      ...(settledTasks ? { settledTasks } : {}),
      ...(stops?.supportsTaskStop ? { supportsTaskStop: true } : {}),
      ...(session.params.provider === 'codex' || !stops?.supportsStopAll
        ? { supportsStopAll: stops?.supportsStopAll === true }
        : {}),
      children: views,
      ...(finishedRuns.length > 0
        ? { finishedRuns, ...(lastSendAt !== undefined ? { lastSendAt } : {}) }
        : {}),
      ...(incomplete ? { incomplete: true } : {}),
      ...(commandDetailsAvailable.length > 0 ? { commandDetailsAvailable } : {})
    }
  }
}
