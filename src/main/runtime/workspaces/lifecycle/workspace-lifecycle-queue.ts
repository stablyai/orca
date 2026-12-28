import { ownerConfirmed, recovers, type Pause } from './workspace-lifecycle-pause'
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
}

type WorkspaceQueue = {
  entries: Entry[]
  paused: Pause | null
  /** A finished create or delete, held until a fresh listing shows its membership. */
  settling: number
  draining: boolean
  /** Ends a wait on the pause early: a forced delete or matching recovery arrived. */
  wake: (() => void) | null
}

type Signal = { promise: Promise<void>; notify: () => void }

// Long enough for a lookup on a reachable host, so its command keeps its place in the order.
const LOOKUP_ORDER_WAIT_MS = 500

// The pause may have started after the commands arrived. Keep the running entry and
// use arrival order within each group, including entries whose lookup finished late.
function nextEntry(queue: WorkspaceQueue) {
  const head = queue.entries[0]
  if (!queue.paused || head?.state !== 'queued') {
    return head
  }
  return queue.entries.find((entry) => recovers(queue.paused, entry.command)) ?? head
}

function signal(): Signal {
  let notify!: () => void
  const promise = new Promise<void>((resolve) => (notify = resolve))
  return { promise, notify }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.())
}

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
    let key: string | null
    try {
      key = await resolveKey()
    } finally {
      this.resolving.delete(seq)
      const resolved = this.resolved
      this.resolved = signal()
      resolved.notify()
    }
    return key === null ? command.run() : this.enqueue(key, command, seq)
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
      const head = nextEntry(queue)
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
    const stored = boundToSubmitter(command) as LifecycleCommand<unknown>
    const entry: Entry = {
      kind: command.kind,
      seq,
      state: 'queued',
      command: stored,
      reply,
      settle
    }
    const after = queue.entries.findIndex((q) => q.state === 'queued' && q.seq > seq)
    queue.entries.splice(after === -1 ? queue.entries.length : after, 0, entry)
    this.revision.bump()
    if (command.delete?.force || recovers(queue.paused, stored)) {
      queue.wake?.()
    }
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
    for (const entry of cancelled) {
      entry.settle({ outcome: 'settled', error: new Error(WORKSPACE_DELETED_ERROR), threw: true })
    }
  }

  private async drain(key: string): Promise<void> {
    const queue = this.queues.get(key)
    if (!queue || queue.draining) {
      return
    }
    queue.draining = true
    try {
      for (let head = nextEntry(queue); head; head = nextEntry(queue)) {
        if (head.state === 'running' || !head.command) {
          // A create running outside the queue; its close drains again.
          return
        }
        const waitMs = this.lookupWaitMs(head.seq)
        if (waitMs > 0) {
          await Promise.race([this.resolved.promise, this.retryDelay(waitMs)])
          continue
        }
        // A matching workspace and hosts cannot authorize recovery of a replacement VM.
        // Reject here as the first sleep may have paused after the retry was queued.
        if (
          queue.paused &&
          recovers(queue.paused, head.command) &&
          queue.paused.sleepVmId !== head.command.sleepVmId
        ) {
          queue.entries.splice(queue.entries.indexOf(head), 1)
          this.revision.bump()
          head.settle({ outcome: 'settled', error: new Error('workspace_vm_changed'), threw: true })
          continue
        }
        if (queue.paused && !head.command.delete?.force && !recovers(queue.paused, head.command)) {
          const paused = queue.paused
          if (
            (await ownerConfirmed(queue, paused, this.membership, this.retryDelay)) &&
            queue.paused === paused
          ) {
            queue.paused = null
            this.revision.bump()
          }
          continue
        }
        await this.runHead(key, queue, head, head.command)
      }
    } finally {
      queue.draining = false
      this.forgetIfIdle(key, queue)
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
      // A failed recovery cannot replace the original owner's observation.
      if (!recovers(queue.paused, command)) {
        queue.paused = {
          kind: head.kind,
          sleepScope: command.sleepScope,
          sleepVmId: command.sleepVmId,
          observe: command.observe ?? null
        }
      }
    } else if (
      !result.threw &&
      (head.kind === 'delete' ||
        (result.outcome === 'recovered' && recovers(queue.paused, command)))
    ) {
      queue.paused = null
      if (head.kind === 'delete') {
        queue.settling += 1
        this.membership(() => {
          queue.settling -= 1
          this.revision.bump()
          this.forgetIfIdle(key, queue)
        })
      }
    }
    head.settle(result)
    this.revision.bump()
  }

  private forgetIfIdle(key: string, queue: WorkspaceQueue): void {
    const idle = !queue.entries.length && !queue.paused && !queue.settling && !queue.draining
    if (idle && this.queues.get(key) === queue) {
      this.queues.delete(key)
    }
  }
}
