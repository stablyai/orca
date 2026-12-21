import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import {
  deleteChatHistoryOfDeletedWorkspaces,
  type ChatHistorySweepOptions
} from './deleted-workspace-chat-history'
import {
  reportChatHistoryCleanupRun,
  type ChatHistoryCleanupOutcome,
  type ChatHistoryCleanupTelemetry
} from '../../../telemetry/deleted-chats-telemetry'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { withSpan } from '../../../observability/tracer'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { OldOrcaChatsDeletion } from '../../../../shared/workspace-cleanup/old-orca-chats'
import { deleteOldOrcaChats, type OldOrcaChatSelection } from './old-orca-chats'

// Listing every transcript costs a stat and a cache read per file, so hourly runs sweep chats less often.
const HOURLY_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
const CHAT_HISTORY_SWEEP_BUDGET_MS = 5 * 60_000
const CHAT_HISTORY_SWEEP_MINUTES = 15
const CHAT_HISTORY_SWEEP_TIMEOUT_MS = CHAT_HISTORY_SWEEP_MINUTES * 60_000
// Chats left for later are retried alone once conversion has copied them and gone quiet, never on a timer.
const COPIES_SETTLE_MS = 30 * 1000
// Each retry re-proves the catalog, so copies that trickle in share one retry per gap.
const MIN_RETRY_GAP_MS = 10 * 60 * 1000

type SubscribeCopied = (listener: (sessionId: string) => void) => (() => void) | null

class ChatHistorySweepTimeout extends Error {
  constructor() {
    super(`Chat history sweep timed out after ${CHAT_HISTORY_SWEEP_MINUTES} minutes.`)
    this.name = 'AbortError'
  }
}

/** When a cleanup run also sweeps chat history of deleted workspaces, and the sweep itself. */
export class ChatHistorySweepSchedule {
  private lastSweptAt = 0
  private resumeAfter: string | null = null
  // Chats the last sweep left uncopied, and those conversion has copied since.
  private skipped = new Set<string>()
  private copied = new Set<string>()
  private unsubscribeCopied: (() => void) | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  // A sweep supersedes a retry that overlaps it: its result is the fresher one.
  private generation = 0
  private sweeping = false
  private readonly draining = new Set<Promise<unknown>>()
  private lastAttemptAt = Number.NEGATIVE_INFINITY
  private queue: Promise<unknown> | null = null

  constructor(
    private readonly store: RuntimeStore,
    private readonly signal: AbortSignal,
    private readonly subscribeCopied: SubscribeCopied = (listener) =>
      getStructuredAgentSessionHost()?.deps.store.onChatCopied(listener) ?? null
  ) {
    signal.addEventListener('abort', () => this.leaveSkipped([]), { once: true })
  }

  /** Which parts are on: turning on another part sweeps again, even while one already was. */
  enabledParts(): ReadonlySet<'orca-chats' | 'transcripts'> {
    const settings = this.store.getSettings()
    return new Set([
      ...(settings.deleteOrcaChatsWithWorkspace === true ? (['orca-chats'] as const) : []),
      ...(settings.deleteAgentTranscriptsWithWorkspace === true ? (['transcripts'] as const) : [])
    ])
  }

  isOn(): boolean {
    return this.enabledParts().size > 0
  }

  isDue(trigger: WorkspaceCleanupRunTrigger, now: number): boolean {
    return (
      this.isOn() &&
      (trigger !== 'hourly' ||
        this.resumeAfter !== null ||
        now - this.lastSweptAt >= HOURLY_SWEEP_INTERVAL_MS)
    )
  }

  /** When an hourly run next sweeps; startup, settings, Clean up now and the CLI always do. */
  hourlyDueAt(): number {
    return this.resumeAfter !== null ? 0 : this.lastSweptAt + HOURLY_SWEEP_INTERVAL_MS
  }

  /** A failed sweep leaves its due date unchanged so the next run can retry. */
  sweepIfDue(
    trigger: WorkspaceCleanupRunTrigger,
    now: number
  ): Promise<Pick<WorkspaceCleanupRun, 'chatHistory' | 'error'>> {
    return this.exclusive(() => this.sweepWhenDue(trigger, now))
  }

  deleteOrcaChats(
    selected: OldOrcaChatSelection,
    replyBy: number,
    turnOn: () => Promise<void>
  ): Promise<OldOrcaChatsDeletion> {
    return this.exclusive(() =>
      deleteOldOrcaChats(
        this.store,
        this.signal,
        selected,
        replyBy,
        turnOn,
        (ids, options) => this.runSweep(ids, options),
        CHAT_HISTORY_SWEEP_BUDGET_MS
      )
    )
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue ? this.queue.then(work) : work()
    const settled = next.finally(() => {
      if (this.queue === tail) {
        this.queue = null
      }
    })
    const tail = settled.catch(() => undefined)
    this.queue = tail
    return settled
  }

  private async sweepWhenDue(
    trigger: WorkspaceCleanupRunTrigger,
    now: number
  ): Promise<Pick<WorkspaceCleanupRun, 'chatHistory' | 'error'>> {
    if (!this.isDue(trigger, now) || this.signal.aborted) {
      return {}
    }
    this.generation += 1
    this.sweeping = true
    const settings = this.store.getSettings()
    const started = performance.now()
    // Listening from the start: a chat skipped early may be copied before the sweep ends.
    try {
      this.listenForCopies()
      const { transcripts, orcaChats, resumeAfter, telemetry } = await this.runSweep(undefined, {
        resumeAfter: this.resumeAfter ?? undefined,
        budgetEndsAt: started + CHAT_HISTORY_SWEEP_BUDGET_MS
      })
      this.resumeAfter = resumeAfter ?? null
      if (this.resumeAfter === null) {
        this.lastSweptAt = now
      }
      const outcome = telemetry?.outcome ?? (resumeAfter ? 'budget_resumed' : 'completed')
      this.reportRun(trigger, outcome, started, settings, telemetry)
      this.lastAttemptAt = performance.now()
      this.leaveSkipped(orcaChats.skipped ?? [])
      return {
        chatHistory: {
          deleted: transcripts.deleted + orcaChats.deleted,
          ...(transcripts.alreadyAbsent ? { alreadyAbsent: transcripts.alreadyAbsent } : {}),
          failed: transcripts.failed + orcaChats.failed,
          freedBytes: transcripts.freedBytes + orcaChats.freedBytes,
          ...(transcripts.codexReconciliation
            ? { codexReconciliation: transcripts.codexReconciliation }
            : {})
        }
      }
    } catch (error) {
      if (this.signal.aborted) {
        return {}
      }
      const timedOut = error instanceof ChatHistorySweepTimeout
      this.reportRun(trigger, timedOut ? 'timed_out' : 'failed', started, settings)
      if (timedOut && this.store.getSettings().deleteOrcaChatsWithWorkspace === true) {
        // The timed-out sweep may not have returned its skipped chats yet.
        this.leaveSkipped([...this.skipped, ...this.copied])
      }
      return { error: errorMessage(error) }
    } finally {
      this.sweeping = false
      this.copied = new Set([...this.copied].filter((id) => this.skipped.has(id)))
      if (this.copied.size > 0) {
        this.armCopiedRetry()
      } else if (this.skipped.size === 0) {
        this.stopListening()
      }
    }
  }

  private runSweep(onlyOrcaChats?: ReadonlySet<string>, options?: ChatHistorySweepOptions) {
    return withSpan('workspaceCleanup.chatHistory', async () => {
      if (this.draining.size > 0) {
        throw new Error('Previous chat history sweep is still stopping.')
      }
      const deadline = new AbortController()
      const signal = AbortSignal.any([this.signal, deadline.signal])
      const timer = setTimeout(() => {
        deadline.abort(new ChatHistorySweepTimeout())
      }, CHAT_HISTORY_SWEEP_TIMEOUT_MS)
      const work = deleteChatHistoryOfDeletedWorkspaces(this.store, signal, onlyOrcaChats, options)
      try {
        return await waitForPromiseWithSignal(work, signal)
      } finally {
        clearTimeout(timer)
        if (deadline.signal.aborted) {
          // Some filesystem calls cannot be cancelled. Keep them from stacking up on retries.
          this.draining.add(work)
          const settled = (): void => {
            this.draining.delete(work)
            this.armCopiedRetry()
          }
          void work.then(settled, settled)
        }
      }
    })
  }

  private armCopiedRetry(): void {
    if (
      !this.sweeping &&
      this.copied.size > 0 &&
      this.draining.size === 0 &&
      !this.signal.aborted
    ) {
      this.armSettle()
    }
  }

  /** Waits, without polling, for these chats' copies; listens only while some are waiting. */
  private leaveSkipped(sessionIds: readonly string[]): void {
    this.skipped = this.signal.aborted ? new Set() : new Set(sessionIds)
    this.copied = new Set([...this.copied].filter((id) => this.skipped.has(id)))
    if (this.skipped.size === 0) {
      this.stopListening()
    } else {
      this.listenForCopies()
    }
  }

  private listenForCopies(): void {
    if (this.signal.aborted) {
      return
    }
    this.unsubscribeCopied ??= this.subscribeCopied((sessionId) => {
      // During a sweep every copy counts: which chats it skips is known only when it ends.
      if (this.sweeping) {
        this.copied.add(sessionId)
      } else if (this.skipped.has(sessionId)) {
        this.copied.add(sessionId)
        this.armCopiedRetry()
      }
    })
  }

  private stopListening(): void {
    this.unsubscribeCopied?.()
    this.unsubscribeCopied = null
    this.copied.clear()
    this.clearSettle()
  }

  // A pass copies chats one after another: one retry once they stop, not one per chat.
  private armSettle(): void {
    this.clearSettle()
    const gap = this.lastAttemptAt + MIN_RETRY_GAP_MS - performance.now()
    this.settleTimer = setTimeout(
      () => {
        this.settleTimer = null
        void this.exclusive(() => this.retryCopied())
      },
      Math.max(COPIES_SETTLE_MS, gap)
    )
    this.settleTimer.unref?.()
  }

  /** Checks and deletes only the copied chats left for later, each as freshly as a full sweep does. */
  private async retryCopied(): Promise<void> {
    const settings = this.store.getSettings()
    if (
      this.sweeping ||
      this.draining.size > 0 ||
      this.copied.size === 0 ||
      settings.deleteOrcaChatsWithWorkspace !== true ||
      this.signal.aborted
    ) {
      return
    }
    const ids = this.copied
    const generation = this.generation
    this.copied = new Set()
    this.lastAttemptAt = performance.now()
    const started = performance.now()
    try {
      const { orcaChats, resumeAfter, telemetry } = await this.runSweep(ids)
      const outcome = telemetry?.outcome ?? (resumeAfter ? 'budget_resumed' : 'completed')
      this.reportRun('retry', outcome, started, settings, telemetry)
      if (generation === this.generation) {
        const left = new Set(orcaChats.skipped)
        this.leaveSkipped([...this.skipped].filter((id) => !ids.has(id) || left.has(id)))
      }
    } catch (error) {
      if (!this.signal.aborted) {
        const timedOut = error instanceof ChatHistorySweepTimeout
        this.reportRun('retry', timedOut ? 'timed_out' : 'failed', started, settings)
        if (timedOut && generation === this.generation) {
          // The next hourly pass retries from fresh evidence without repeating work on a timer.
          this.lastSweptAt = 0
        }
      }
      console.warn('[workspace-cleanup] Retrying chats left for later failed', error)
    }
  }

  private reportRun(
    trigger: WorkspaceCleanupRunTrigger | 'retry',
    outcome: ChatHistoryCleanupOutcome,
    started: number,
    settings: ReturnType<RuntimeStore['getSettings']>,
    telemetry?: ChatHistoryCleanupTelemetry
  ): void {
    reportChatHistoryCleanupRun({
      trigger,
      outcome,
      orcaChatsOn: settings.deleteOrcaChatsWithWorkspace === true,
      transcriptsOn: settings.deleteAgentTranscriptsWithWorkspace === true,
      telemetry,
      elapsedMs: performance.now() - started
    })
  }

  private clearSettle(): void {
    clearTimeout(this.settleTimer ?? undefined)
    this.settleTimer = null
  }
}
