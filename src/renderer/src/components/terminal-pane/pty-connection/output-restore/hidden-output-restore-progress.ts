import type { Terminal } from '@xterm/xterm'
import {
  HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MS,
  HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS,
  HIDDEN_OUTPUT_RESTORE_OVERDUE_MS
} from './hidden-output-restore-limits'
import {
  cancelScheduledHiddenOutputRestore,
  scheduleHiddenOutputRestore
} from './hidden-output-restore-scheduler'

type ReplayingSnapshot = {
  seq: number
  pendingDeliveryStartSeq?: number
  paintsContent: boolean
}

/** What restore this pane owes, for which PTY, and how far the current one got. */
export class HiddenOutputRestoreProgress {
  private readonly terminal: Terminal
  private owed = false
  private task: Promise<void> | null = null
  // Unlike `task`, this survives abandonment: the snapshot is still being fetched or drawn.
  private running: {
    task: Promise<void>
    ptyId: string | null
    drawing: boolean
  } | null = null
  private lossSince: number | null = null
  private lossDisclosed = false
  // The bookkeeping belongs to one PTY even when reattach reuses the pane object.
  private owner: string | null = null
  private legacyHostPtyId: string | null = null
  private freshSnapshotNeeded = false
  private unhideSeq: number | null = null
  // Queued snapshot writes can outlive abandonment; the fallback drain must not duplicate the live bytes they cover.
  private replaying: ReplayingSnapshot | null = null
  private waitsForRetry = false
  private waitsForTurn = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private foregroundDeadlineTimer: ReturnType<typeof setTimeout> | null = null
  private currentGeneration = 0
  private request = 0
  private paintedImageSeq: number | null = null

  constructor(terminal: Terminal) {
    this.terminal = terminal
  }

  get needed(): boolean {
    return this.owed
  }

  get inFlight(): Promise<void> | null {
    return this.task
  }

  get ptyId(): string | null {
    return this.owner
  }

  /** Changes when the restore is reset or abandoned, which outdates any work captured before. */
  get generation(): number {
    return this.currentGeneration
  }

  get retryDeferred(): boolean {
    return this.waitsForRetry
  }

  get scheduled(): boolean {
    return this.waitsForTurn
  }

  get retryScheduled(): boolean {
    return this.retryTimer !== null
  }

  get foregroundDeadlineArmed(): boolean {
    return this.foregroundDeadlineTimer !== null
  }

  get replayingSnapshot(): ReplayingSnapshot | null {
    return this.replaying
  }

  get awaitsUnhideCoverage(): boolean {
    return this.unhideSeq !== null
  }

  owe(ptyId: string): void {
    this.owner = ptyId
    this.owed = true
  }

  oweAgain(): void {
    this.owed = true
  }

  /** The running restore cannot cover what was just lost; it must fetch another snapshot. */
  requireFreshSnapshot(): void {
    this.freshSnapshotNeeded = true
  }

  claim(ptyId: string): void {
    this.owner = ptyId
  }

  track(task: Promise<void>): void {
    this.task = task
    this.running = { task, ptyId: this.owner, drawing: false }
    this.lossSince ??= Date.now()
  }

  noteSnapshotAnswered(): void {
    if (this.running) {
      this.running.drawing = true
    }
    this.endLoss()
  }

  /** Whether an abandoned restore of this PTY is still being fetched or drawn. */
  isAbandonedRunning(ptyId: string): boolean {
    return this.task === null && this.running?.ptyId === ptyId
  }

  /** True once per loss, when no snapshot arrived in time over all requests together. */
  takeOverdueLoss(): boolean {
    if (this.lossDisclosed || this.running?.drawing) {
      return false
    }
    // Hiding the tab stopped the clock, and an old request still open keeps a new one from starting it.
    this.lossSince ??= Date.now()
    this.lossDisclosed = Date.now() - this.lossSince >= HIDDEN_OUTPUT_RESTORE_OVERDUE_MS
    return this.lossDisclosed
  }

  /** The user was told, and a later request may still repair it. */
  keepLossDisclosed(): void {
    this.lossDisclosed = true
  }

  /** The loss is repaired, given up or hidden; returns whether the user was told. */
  endLoss(): boolean {
    const disclosed = this.lossDisclosed
    this.lossSince = null
    this.lossDisclosed = false
    return disclosed
  }

  settle(task: Promise<void>): void {
    if (this.task === task) {
      this.task = null
    }
    if (this.running?.task === task) {
      this.running = null
    }
  }

  beginSnapshot(): void {
    if (this.task !== null && this.running) {
      this.running.drawing = false
    }
    this.owed = false
    this.request += 1
    this.paintedImageSeq = null
  }

  /** Numbers the snapshot requests, so an image can tell which one it arrived during. */
  get snapshotRequest(): number {
    return this.request
  }

  /** The host pushed an image during `request` and the pane now shows it. */
  notePaintedImage(seq: number | undefined, request: number): void {
    this.paintedImageSeq = seq !== undefined && request === this.request ? seq : null
  }

  /** The seq the pane already shows when a snapshot at `seq` would take it back. */
  paintedPast(seq: number | undefined): number | undefined {
    return seq !== undefined && this.paintedImageSeq !== null && seq < this.paintedImageSeq
      ? this.paintedImageSeq
      : undefined
  }

  oweAfterMissedSnapshot(): void {
    this.owed = true
    this.freshSnapshotNeeded = false
  }

  complete(): void {
    this.owed = false
    this.owner = null
    this.cancelForegroundDeadline()
  }

  beginReplay(snapshot: ReplayingSnapshot): void {
    this.replaying = snapshot
  }

  /** The restore must end with a snapshot at or past `markerSeq`. */
  requireUnhideCoverage(markerSeq: number): void {
    this.unhideSeq = Math.max(this.unhideSeq ?? 0, markerSeq)
  }

  dropUnhideCoverage(): void {
    this.unhideSeq = null
  }

  /** Whether a snapshot painted up to `seq` still leaves something only a later one covers. */
  needsSnapshotAfter(seq: number): boolean {
    return this.freshSnapshotNeeded || (this.unhideSeq !== null && seq < this.unhideSeq)
  }

  /** The replay finished; returns whether another snapshot is still required. */
  finishReplay(snapshotSeq: number | undefined): boolean {
    const uncoveredUnhide =
      this.unhideSeq !== null &&
      (typeof snapshotSeq !== 'number' ||
        !Number.isFinite(snapshotSeq) ||
        snapshotSeq < this.unhideSeq)
    const needsFreshSnapshot = this.freshSnapshotNeeded || uncoveredUnhide
    this.replaying = null
    this.freshSnapshotNeeded = false
    if (!uncoveredUnhide) {
      this.unhideSeq = null
    }
    return needsFreshSnapshot
  }

  markLegacyHost(ptyId: string): void {
    this.legacyHostPtyId = ptyId
  }

  isLegacyHost(ptyId: string | null): boolean {
    return this.legacyHostPtyId === ptyId
  }

  /** Waits for this pane's turn among the inactive panes being restored. */
  waitForTurn(restore: () => boolean): void {
    if (this.waitsForTurn) {
      return
    }
    this.waitsForTurn = true
    scheduleHiddenOutputRestore(
      this.terminal,
      () => {
        this.waitsForTurn = false
        return restore()
      },
      'inactive'
    )
  }

  cancelTurn(): void {
    this.waitsForTurn = false
    cancelScheduledHiddenOutputRestore(this.terminal)
  }

  deferRetry(): void {
    this.waitsForRetry = true
  }

  allowRetry(): void {
    this.waitsForRetry = false
  }

  scheduleRetry(retry: () => void): void {
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      retry()
    }, HIDDEN_OUTPUT_RESTORE_DEFERRED_RETRY_MS)
  }

  cancelRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  armForegroundDeadline(onDeadline: () => void): void {
    this.foregroundDeadlineTimer = setTimeout(() => {
      this.foregroundDeadlineTimer = null
      onDeadline()
    }, HIDDEN_OUTPUT_RESTORE_FOREGROUND_TIMEOUT_MS)
  }

  cancelForegroundDeadline(): void {
    if (this.foregroundDeadlineTimer !== null) {
      clearTimeout(this.foregroundDeadlineTimer)
      this.foregroundDeadlineTimer = null
    }
  }

  cancelTimers(): void {
    this.cancelRetry()
    this.cancelForegroundDeadline()
  }

  /** Nothing is owed any more; a task already running sees its generation outdated and stops. */
  reset(): void {
    this.owed = false
    this.owner = null
    this.freshSnapshotNeeded = false
    this.unhideSeq = null
    this.replaying = null
    this.waitsForRetry = false
    this.currentGeneration += 1
    this.cancelTurn()
    this.cancelTimers()
  }

  /** Like `reset`, but also lets a new restore start before the running task settles. */
  abandon(): void {
    this.reset()
    this.task = null
  }
}
