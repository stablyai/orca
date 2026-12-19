import { randomUUID } from 'node:crypto'
import type {
  TerminalPromptQueueEvent,
  TerminalPromptQueueOp,
  TerminalPromptQueueSnapshot,
  TerminalPromptQueueUpdateResult
} from '../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import type { PromptQueueHost } from './prompt-queue-host'
import {
  applyPromptQueueOp,
  createPromptQueueRecord,
  projectPromptQueueSnapshot,
  type PromptQueueBinding
} from './prompt-queue-state'
import {
  markFlightUncertain,
  pauseQueue,
  type PromptQueueDriver,
  type QueueEntry,
  type StepOutcome
} from './prompt-queue-entry'
import { advancePromptQueueFlight } from './prompt-queue-flight'
import { stepPromptQueueGate } from './prompt-queue-gate'

type Listener = (event: TerminalPromptQueueEvent) => void

/**
 * One queue per pane, driven on the host that owns the pane's terminal. A prompt goes out only after
 * fresh evidence that the agent finished the previous one and waits at an empty composer; a timer
 * alone never sends. Anything it cannot confirm stops the queue for a person to answer.
 */
export class TerminalPromptQueueEngine implements PromptQueueDriver {
  private readonly entries = new Map<string, QueueEntry>()
  private readonly listeners = new Set<Listener>()
  private readonly dirty = new Set<string>()
  private readonly removed = new Set<string>()
  // Open streams per client: a client can hold an edit only while one is open.
  private readonly liveSubscribers = new Map<string, number>()
  // One counter for every queue, so a pane's next queue outranks any frame of its last.
  private revision = 0
  private publishScheduled = false

  constructor(
    readonly host: PromptQueueHost,
    private readonly newId: () => string = randomUUID
  ) {}

  snapshots(): TerminalPromptQueueSnapshot[] {
    return [...this.entries.values()].map((entry) => projectPromptQueueSnapshot(entry.record))
  }

  snapshot(paneKey: string): TerminalPromptQueueSnapshot | null {
    const entry = this.entries.get(paneKey)
    return entry ? projectPromptQueueSnapshot(entry.record) : null
  }

  subscribe(listener: Listener, subscriberId?: string): () => void {
    this.listeners.add(listener)
    if (subscriberId) {
      this.liveSubscribers.set(subscriberId, (this.liveSubscribers.get(subscriberId) ?? 0) + 1)
    }
    listener({ queues: this.snapshots(), removedPaneKeys: [], reset: true })
    let open = true
    return () => {
      if (!open) {
        return
      }
      open = false
      this.listeners.delete(listener)
      if (subscriberId) {
        this.leave(subscriberId)
      }
    }
  }

  update(paneKey: string, op: TerminalPromptQueueOp): TerminalPromptQueueUpdateResult {
    const existing = this.entries.get(paneKey)
    // Only these make sense on a pane with no queue yet; pausing first lets a person list before any send.
    if (!existing && op.kind !== 'enqueue' && op.kind !== 'pause') {
      return { ok: false, refused: 'not-found', snapshot: null }
    }
    if (!existing && !this.host.resolvePane(paneKey)) {
      return { ok: false, refused: 'no-terminal', snapshot: null }
    }
    // A hold needs a client whose leaving releases it.
    if (op.kind === 'begin-edit' && !this.liveSubscribers.has(op.subscriberId)) {
      return { ok: false, refused: 'locked', snapshot: this.snapshot(paneKey) }
    }
    let binding: PromptQueueBinding | null = null
    if (op.kind === 'enqueue') {
      const target = this.host.resolvePane(paneKey)
      if (!target) {
        return { ok: false, refused: 'no-terminal', snapshot: this.snapshot(paneKey) }
      }
      const session = this.host.readSession(target)
      if (session.kind === 'unsupported-agent') {
        return { ok: false, refused: 'unsupported-agent', snapshot: this.snapshot(paneKey) }
      }
      if (session.kind !== 'agent') {
        return { ok: false, refused: 'no-agent', snapshot: this.snapshot(paneKey) }
      }
      binding = session.binding
    }
    const entry = existing ?? this.createEntry(paneKey)
    const refused = applyPromptQueueOp(entry.record, op, {
      binding,
      newItemId: this.newId,
      now: this.host.now()
    })
    if (refused) {
      if (!existing) {
        this.entries.delete(paneKey)
      }
      return { ok: false, refused, snapshot: this.snapshot(paneKey) }
    }
    this.changed(entry)
    this.kick(entry)
    return { ok: true, snapshot: projectPromptQueueSnapshot(entry.record) }
  }

  /** An agent left this PTY, or the PTY ended: re-read every queue that names it. */
  wakePty(ptyId: string): void {
    for (const entry of this.entries.values()) {
      if (
        entry.flight?.target.ptyId === ptyId ||
        entry.record.items.some((item) => item.binding.ptyId === ptyId)
      ) {
        this.kick(entry)
      }
    }
  }

  /** The pane's agent changed state; a queue with work re-reads it at once rather than at its next recheck. */
  wakePane(paneKey: string): void {
    const entry = this.entries.get(paneKey)
    if (entry && (entry.flight || entry.record.items.some((item) => item.state === 'pending'))) {
      this.kick(entry)
    }
  }

  /** A client's last stream closed; an edit it held must not hold the queue forever. */
  private leave(subscriberId: string): void {
    const open = (this.liveSubscribers.get(subscriberId) ?? 1) - 1
    if (open > 0) {
      this.liveSubscribers.set(subscriberId, open)
      return
    }
    this.liveSubscribers.delete(subscriberId)
    for (const entry of this.entries.values()) {
      if (entry.record.editing?.subscriberId === subscriberId) {
        entry.record.editing = null
        this.changed(entry)
        this.kick(entry)
      }
    }
  }

  /** Pane closed by its owner: the queue goes with it. */
  forgetPane(paneKey: string): void {
    const entry = this.entries.get(paneKey)
    if (!entry) {
      return
    }
    entry.disposed = true
    entry.waitAbort?.abort()
    this.entries.delete(paneKey)
    this.removed.add(paneKey)
    this.dirty.delete(paneKey)
    this.schedulePublish()
  }

  dispose(): void {
    for (const paneKey of this.entries.keys()) {
      this.forgetPane(paneKey)
    }
    this.listeners.clear()
  }

  private createEntry(paneKey: string): QueueEntry {
    const entry: QueueEntry = {
      record: createPromptQueueRecord(paneKey),
      flight: null,
      running: false,
      kicked: false,
      waitAbort: null,
      disposed: false
    }
    this.entries.set(paneKey, entry)
    this.removed.delete(paneKey)
    return entry
  }

  private kick(entry: QueueEntry): void {
    if (entry.disposed) {
      return
    }
    if (entry.running) {
      entry.kicked = true
      entry.waitAbort?.abort()
      return
    }
    void this.drive(entry)
  }

  private async drive(entry: QueueEntry): Promise<void> {
    entry.running = true
    try {
      for (;;) {
        entry.kicked = false
        const next = await this.step(entry)
        if (entry.disposed) {
          return
        }
        if (next === 'idle' && !entry.kicked) {
          this.dropIfEmpty(entry)
          return
        }
      }
    } catch (error) {
      console.error('[prompt-queue] driver failed', { paneKey: entry.record.paneKey, error })
      if (entry.flight) {
        markFlightUncertain(this, entry, entry.flight, 'write-unknown')
      } else {
        pauseQueue(this, entry, 'user')
      }
    } finally {
      entry.running = false
    }
  }

  private step(entry: QueueEntry): Promise<StepOutcome> {
    return entry.flight
      ? advancePromptQueueFlight(this, entry, entry.flight)
      : stepPromptQueueGate(this, entry)
  }

  private dropIfEmpty(entry: QueueEntry): void {
    const queue = entry.record
    if (queue.items.length === 0 && !queue.paused && !queue.editing && !entry.flight) {
      this.forgetPane(queue.paneKey)
    }
  }

  changed(entry: QueueEntry, structural = true): void {
    if (structural) {
      entry.record.revision = ++this.revision
    }
    this.dirty.add(entry.record.paneKey)
    this.schedulePublish()
  }

  private schedulePublish(): void {
    if (this.publishScheduled) {
      return
    }
    this.publishScheduled = true
    queueMicrotask(() => {
      this.publishScheduled = false
      const queues = [...this.dirty]
        .map((paneKey) => this.entries.get(paneKey))
        .filter((entry): entry is QueueEntry => entry !== undefined)
        .map((entry) => projectPromptQueueSnapshot(entry.record))
      const removedPaneKeys = [...this.removed]
      this.dirty.clear()
      this.removed.clear()
      if (queues.length === 0 && removedPaneKeys.length === 0) {
        return
      }
      for (const listener of this.listeners) {
        try {
          listener({ queues, removedPaneKeys })
        } catch (error) {
          console.error('[prompt-queue] listener threw', error)
        }
      }
    })
  }
}
