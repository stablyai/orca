import { ProducerRevision } from '../../sidebar-inputs/producer-revision'
import type {
  WorkspaceLifecycleHint,
  WorkspaceLifecycleKind
} from '../../../../shared/sidebar-list/feed-facts/workspace-lifecycle-hints'
import type { WorkspaceCreationsSnapshot } from '../../../../shared/sidebar-list/feed-facts/workspace-creations'
import {
  WORKSPACE_DELETED_ERROR,
  attemptLifecycleCommand,
  boundToSubmitter,
  type LifecycleAttempt,
  type LifecycleCommand,
  type LifecycleMembership
} from './workspace-lifecycle-command'
import {
  WorkspaceLifecycleCreations,
  type WorkspaceCreationHandle
} from './workspace-lifecycle-creations'

type Entry = {
  kind: WorkspaceLifecycleKind
  /** Arrival order across every workspace, so a command waiting on its lookup keeps its place. */
  seq: number
  state: 'queued' | 'running'
  /** Null for a create, which runs outside the queue between open and close. */
  command: LifecycleCommand<unknown> | null
  reply: Promise<unknown> | null
  settle: (attempt: LifecycleAttempt) => void
  notifiedPaused?: boolean
}

type Pause = { kind: WorkspaceLifecycleKind; observe: (() => Promise<void>) | null }

type WorkspaceQueue = {
  entries: Entry[]
  paused: Pause | null
  /** A finished create or delete, held until a fresh listing shows its membership. */
  settling: number
  draining: boolean
  /** Ends a wait on the pause early: a forced delete arrived. */
  wake: (() => void) | null
}

type Signal = { promise: Promise<void>; notify: () => void }

const OBSERVE_RETRY_MS = 5_000
// Long enough for a lookup on a reachable host, so its command keeps its place in the order.
const LOOKUP_ORDER_WAIT_MS = 500

function signal(): Signal {
  let notify!: () => void
  return { promise: new Promise<void>((resolve) => (notify = resolve)), notify }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms).unref?.())

/** Serialize commands per host/workspace without merging. Delete cancels queued work and awaits running work; unconfirmed outcomes pause until owner observation, never replay. Pending state is lost on restart. */
export class WorkspaceLifecycleQueue {
  readonly revision = new ProducerRevision()
  private readonly queues = new Map<string, WorkspaceQueue>()
  private membership: LifecycleMembership = (done) => done()
  private nextSeq = 0
  /** Bound waits for earlier unresolved lookups so one dead host cannot stall every workspace. */
  private readonly resolving = new Map<number, number>()
  private resolved: Signal = signal()
  private readonly creations = new WorkspaceLifecycleCreations<Entry>({
    revision: this.revision,
    membership: () => this.membership,
    deletePending: (key) => this.deletePending(key),
    bind: (key) => this.bindCreate(key),
    finish: (key, entry) => this.finishEntry(key, entry)
  })

  constructor(
    private readonly retryDelay: (ms: number) => Promise<void> = sleep,
    private readonly now: () => number = Date.now
  ) {}

  private lookupWaitMs(seq: number): number {
    const waits = [...this.resolving].flatMap(([earlier, arrivedAt]) =>
      earlier < seq ? [arrivedAt + LOOKUP_ORDER_WAIT_MS - this.now()] : []
    )
    return Math.max(0, ...waits)
  }

  /** Where finished creates and deletes wait to be listed; until set they settle at once. */
  setMembership(membership: LifecycleMembership): void {
    this.membership = membership
  }

  submit<T>(key: string, command: LifecycleCommand<T>): Promise<T> {
    return this.enqueue(key, command, this.nextSeq++)
  }

  /** Reserve arrival order before lookup; null runs directly with no workspace to order. */
  async submitResolving<T>(
    resolveKey: () => Promise<string | null>,
    command: LifecycleCommand<T>
  ): Promise<T> {
    const seq = this.nextSeq++
    this.resolving.set(seq, this.now())
    try {
      const key = await resolveKey()
      return key === null ? command.run() : this.enqueue(key, command, seq)
    } finally {
      this.resolving.delete(seq)
      const resolved = this.resolved
      this.resolved = signal()
      resolved.notify()
    }
  }

  openCreate(
    start: Parameters<WorkspaceLifecycleCreations<Entry>['open']>[0]
  ): WorkspaceCreationHandle {
    return this.creations.open(start)
  }

  hints(): Record<string, WorkspaceLifecycleHint> {
    const hints: Record<string, WorkspaceLifecycleHint> = {}
    for (const [key, queue] of this.queues) {
      const deleting = queue.entries.some((entry) => entry.kind === 'delete')
      const head = queue.entries[0]
      const kind = deleting ? 'delete' : (head?.kind ?? queue.paused?.kind)
      if (kind === undefined) {
        // Only a settling delete is left: it shows until its row leaves the listing.
        if (queue.settling > 0) {
          hints[key] = { kind: 'delete', queuedBehind: 0 }
        }
        continue
      }
      hints[key] = {
        kind,
        queuedBehind: deleting ? 0 : Math.max(0, queue.entries.length - 1),
        ...(queue.paused ? { paused: true as const } : {})
      }
    }
    for (const key of this.creations.settlingKeys()) {
      hints[key] ??= { kind: 'create', queuedBehind: 0 }
    }
    return hints
  }

  creationsSnapshot(): WorkspaceCreationsSnapshot {
    return this.creations.snapshot()
  }

  pausedKeys(): string[] {
    return [...this.queues].flatMap(([key, queue]) => (queue.paused ? [key] : []))
  }

  private enqueue<T>(key: string, command: LifecycleCommand<T>, seq: number): Promise<T> {
    const queue = this.queueFor(key)
    const pendingDelete = queue.entries.find((entry) => entry.kind === 'delete')
    if (pendingDelete) {
      const pending = pendingDelete.command?.delete
      if (command.kind !== 'delete') {
        return Promise.reject(new Error(WORKSPACE_DELETED_ERROR))
      }
      if (pendingDelete.reply && pending?.key != null && pending.key === command.delete?.key) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an equal delete shares the pending delete's reply, as a removal in flight always has.
        return pendingDelete.reply as Promise<T>
      }
      // A forced delete replaces an unforced one still waiting (behind a pause); never a running or already-forced one.
      if (!command.delete?.force || pending?.force || pendingDelete.state === 'running') {
        const label = command.delete?.label ?? key
        return Promise.reject(new Error(`Worktree deletion already in progress: ${label}`))
      }
    }
    if (command.kind === 'delete') {
      this.cancelQueued(queue)
    }
    let settle!: (attempt: LifecycleAttempt) => void
    const reply = new Promise<unknown>((resolve, reject) => {
      settle = (result) => (result.threw ? reject(result.error) : resolve(result.value))
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: widened only to be stored; run's result is handed back to this command's own caller.
    const commandStored = boundToSubmitter(command) as LifecycleCommand<unknown>
    const entry: Entry = {
      kind: command.kind,
      seq,
      state: 'queued',
      command: commandStored,
      reply,
      settle
    }
    // Late lookup results retain arrival order among queued entries.
    const after = queue.entries.findIndex((queued) => queued.state === 'queued' && queued.seq > seq)
    queue.entries.splice(after === -1 ? queue.entries.length : after, 0, entry)
    this.revision.bump()
    if (command.delete?.force) {
      queue.wake?.()
    }
    this.notifyPaused(queue, entry)
    void this.drain(key)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settled only with this command's run result.
    return reply as Promise<T>
  }

  private deletePending(key: string): boolean {
    return this.queues.get(key)?.entries.some((entry) => entry.kind === 'delete') === true
  }

  private queueFor(key: string): WorkspaceQueue {
    let queue = this.queues.get(key)
    if (!queue) {
      queue = { entries: [], paused: null, settling: 0, draining: false, wake: null }
      this.queues.set(key, queue)
    }
    return queue
  }

  private bindCreate(key: string): Entry {
    const queue = this.queueFor(key)
    const entry: Entry = {
      kind: 'create',
      seq: this.nextSeq++,
      state: 'running',
      command: null,
      reply: null,
      settle: () => {}
    }
    // This create already runs outside the queue, ahead of unstarted commands.
    const firstQueued = queue.entries.findIndex((queued) => queued.state === 'queued')
    queue.entries.splice(firstQueued === -1 ? queue.entries.length : firstQueued, 0, entry)
    return entry
  }

  private finishEntry(key: string, entry: Entry): void {
    const queue = this.queues.get(key)
    const index = queue?.entries.indexOf(entry) ?? -1
    if (queue && index !== -1) {
      queue.entries.splice(index, 1)
      this.revision.bump()
      void this.drain(key)
    }
  }

  private cancelQueued(queue: WorkspaceQueue): void {
    const cancelled = queue.entries.filter((entry) => entry.state === 'queued')
    queue.entries = queue.entries.filter((entry) => entry.state !== 'queued')
    const error = new Error(WORKSPACE_DELETED_ERROR)
    cancelled.forEach((entry) => entry.settle({ outcome: 'settled', error, threw: true }))
  }

  private async drain(key: string): Promise<void> {
    const queue = this.queues.get(key)
    if (!queue || queue.draining) {
      return
    }
    queue.draining = true
    try {
      for (let head = queue.entries[0]; head; head = queue.entries[0]) {
        if (head.state === 'running' || !head.command) {
          // A create running outside the queue; its close drains again.
          return
        }
        const waitMs = this.lookupWaitMs(head.seq)
        if (waitMs > 0) {
          await Promise.race([this.resolved.promise, this.retryDelay(waitMs)])
          continue
        }
        if (queue.paused && !head.command.delete?.force) {
          this.notifyPaused(queue, head)
          await this.awaitOwner(queue, queue.paused)
          continue
        }
        await this.runHead(key, queue, head, head.command)
      }
    } finally {
      queue.draining = false
      this.forgetIfIdle(key, queue)
    }
  }

  private notifyPaused(queue: WorkspaceQueue, entry: Entry): void {
    if (queue.paused && !entry.command?.delete?.force && !entry.notifiedPaused) {
      entry.notifiedPaused = true
      try {
        void Promise.resolve(entry.command?.onPausedWait?.()).catch(() => {}) // CHANGED
      } catch {}
    }
  }

  private async runHead(
    key: string,
    queue: WorkspaceQueue,
    head: Entry,
    command: LifecycleCommand<unknown>
  ): Promise<void> {
    head.state = 'running'
    this.revision.bump()
    const result = await attemptLifecycleCommand(command)
    queue.entries.splice(queue.entries.indexOf(head), 1)
    if (result.outcome === 'unverifiable') {
      queue.paused = { kind: head.kind, observe: command.observe ?? null }
      queue.entries.forEach((queued) => this.notifyPaused(queue, queued))
    } else if (head.kind === 'delete' && !result.threw) {
      // Deleted: nothing is left to observe.
      queue.paused = null
      queue.settling += 1
      this.membership(() => {
        queue.settling -= 1
        this.revision.bump()
        this.forgetIfIdle(key, queue)
      })
    }
    head.settle(result)
    this.revision.bump()
  }

  /** Wait for owner observation before lifting the pause; forced delete returns early, silent owners retry later. */
  private async awaitOwner(queue: WorkspaceQueue, paused: Pause): Promise<void> {
    if (!paused.observe) {
      queue.paused = null
      this.revision.bump()
      return
    }
    const woken = new Promise<'woken'>((resolve) => (queue.wake = () => resolve('woken')))
    try {
      const observed = paused.observe().then(
        () => true,
        () => false
      )
      const answered = await Promise.race([observed, woken])
      if (answered === true) {
        await new Promise<void>((done) => this.membership(done))
        if (queue.paused === paused) {
          queue.paused = null
          this.revision.bump()
        }
      } else if (answered === false) {
        await Promise.race([this.retryDelay(OBSERVE_RETRY_MS), woken])
      }
    } finally {
      queue.wake = null
    }
  }

  private forgetIfIdle(key: string, queue: WorkspaceQueue): void {
    const idle = !queue.entries.length && !queue.paused && !queue.settling && !queue.draining
    if (idle && this.queues.get(key) === queue) {
      this.queues.delete(key)
    }
  }
}
