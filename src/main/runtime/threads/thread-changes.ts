import { randomUUID } from 'node:crypto'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  ThreadNotificationIdentity,
  ThreadNotificationSnooze
} from '#shared/notifications/thread-snooze'
import type { ThreadsChangeRequest } from '#shared/rpc-contract/threads/threads-params'
import {
  choiceHolds,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadChoice,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ThreadChangeRefusal, ThreadsChangeResult } from '#shared/threads/thread-wire'
import { snoozeBaseline } from '../push/notifications/thread-notification-snoozes'
import type { ThreadClose } from './close-thread-pane'
import { canReopen } from './closed-thread-list'
import type { ThreadRecordStore } from './thread-record-store'

export type LocatedThread = {
  thread: ThreadIdentity
  /** Its agent's status, while it is open. */
  row?: AgentStatusIpcPayload
  running: boolean
}

type SavedState = { record?: ThreadRecord; snooze?: ThreadNotificationSnooze | number }

type Change = {
  thread: ThreadIdentity
  before: SavedState
  choiceAt?: number
  snoozeRevision?: number
}

/** Only a change someone can still undo; a restart forgets them all. */
const MAX_CHANGES = 50

const refuse = (reason: ThreadChangeRefusal): never => {
  throw new Error(reason)
}

/** Applies what a person chose for one thread, and takes the newest choice back on Undo. */
export class ThreadChanges {
  private readonly changes = new Map<string, Change>()
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(
    private readonly deps: {
      store: ThreadRecordStore
      locate: (id: string) => LocatedThread | undefined
      close: (
        thread: ThreadIdentity,
        options: { current: () => boolean; onlyIfIdle: boolean }
      ) => Promise<ThreadClose>
      markRead: (pane: string) => void
      workerQuestions: (pane: string) => ThreadNotificationIdentity['workerPrompts']
    }
  ) {}

  /** Changes to one thread run in the order they came: a close takes time. */
  change(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    const run = (this.queues.get(request.id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.apply(request))
    const queued = run.finally(() => {
      if (this.queues.get(request.id) === queued) {
        this.queues.delete(request.id)
      }
    })
    this.queues.set(request.id, queued)
    return queued
  }

  private async apply(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    const { store, locate } = this.deps
    if (request.action === 'undo') {
      return this.undo(request.expect)
    }
    const found = locate(request.id) ?? refuse('thread_missing')
    const { thread, row } = found
    const before: SavedState = {
      record: findThreadRecord(store.records(), thread),
      snooze: store.snooze(thread.pane)
    }
    const change: Change = { thread, before }
    const choose = (state: ThreadChoice['state']) => {
      change.choiceAt = this.choose(thread, { state, turn: threadTurn(row) })
    }
    let closed = false
    switch (request.action) {
      case 'done':
        if (found.running) {
          refuse('thread_running')
        }
        choose('done')
        change.snoozeRevision = this.endSnooze(before, thread)
        closed = await this.closeDone(request.id, change, row)
        break
      case 'delete':
        if (row) {
          const options = { current: () => true, onlyIfIdle: false }
          if ((await this.deps.close(thread, options)) !== 'closed') {
            refuse('thread_close_failed')
          }
        }
        choose('deleted')
        this.endSnooze(before, thread)
        // Nothing takes a delete back: this names no change to undo.
        return { change: randomUUID() }
      case 'reopen':
        choose('open')
        break
      case 'wake':
        change.snoozeRevision = this.endSnooze(before, thread)
        break
      case 'snooze':
        if (before.record?.choice?.state === 'done') {
          choose('open')
        }
        change.snoozeRevision = store.setSnooze(thread.pane, {
          agent: thread.agent,
          provider: thread.provider,
          ...(row ? snoozeBaseline(row) : { sentAt: before.record?.closed?.at ?? 0 }),
          workerPrompts: this.deps.workerQuestions(thread.pane),
          until: Date.now() + request.forMs
        })
        this.deps.markRead(thread.pane)
        break
    }
    return { ...this.remember(change), ...(closed ? { closed: true } : {}) }
  }

  /** The tab goes only when nothing is lost with it; otherwise the thread stays open, marked done. */
  private async closeDone(
    id: string,
    change: Change,
    row: AgentStatusIpcPayload | undefined
  ): Promise<boolean> {
    const { thread } = change
    if (!row || !canReopen(thread)) {
      return false
    }
    this.deps.markRead(thread.pane)
    const current = () => {
      const now = this.deps.locate(id)
      return (
        !!now?.row &&
        !now.running &&
        threadKey(now.thread) === threadKey(thread) &&
        threadTurn(now.row) === threadTurn(row) &&
        this.isLatest(change)
      )
    }
    const result = await this.deps
      .close(thread, { current, onlyIfIdle: true })
      .catch((error: unknown): ThreadClose => {
        console.warn('[threads] could not close a done thread', error)
        return 'failed'
      })
    if (result === 'failed') {
      if (this.isLatest(change)) {
        this.restore(change)
      }
      refuse('thread_close_failed')
    }
    return result === 'closed'
  }

  private undo(token: string): ThreadsChangeResult {
    const change = this.changes.get(token)
    if (!change || !this.isLatest(change)) {
      return refuse('thread_changed')
    }
    this.changes.delete(token)
    return this.remember(this.restore(change))
  }

  /** Nothing was chosen since, and no new turn began. */
  private isLatest({ thread, choiceAt, snoozeRevision }: Change): boolean {
    const { store, locate } = this.deps
    const choice = findThreadRecord(store.records(), thread)?.choice
    const row = locate(threadKey(thread))?.row
    const snooze = store.snooze(thread.pane)
    return (
      (choiceAt === undefined ||
        (choice?.at === choiceAt && choiceHolds(choice, row && threadTurn(row)))) &&
      (snoozeRevision === undefined ||
        (typeof snooze === 'object' ? snooze.revision : snooze) === snoozeRevision)
    )
  }

  private restore({ thread, before, choiceAt, snoozeRevision }: Change): Change {
    const { store } = this.deps
    const undone: Change = {
      thread,
      before: {
        record: findThreadRecord(store.records(), thread),
        snooze: store.snooze(thread.pane)
      }
    }
    if (choiceAt !== undefined) {
      const choice = before.record?.choice
      const { state, turn, doneAt } = choice ?? { state: 'open' as const }
      undone.choiceAt = this.choose(thread, {
        state,
        turn,
        ...(state === 'done' ? { doneAt: doneAt ?? choice?.at } : {})
      })
    }
    if (snoozeRevision !== undefined) {
      const { snooze } = before
      undone.snoozeRevision = store.setSnooze(
        thread.pane,
        typeof snooze === 'object' ? snooze : undefined
      )
    }
    return undone
  }

  private choose(thread: ThreadIdentity, choice: Omit<ThreadChoice, 'at'>): number {
    const { store } = this.deps
    const prior = findThreadRecord(store.records(), thread)
    const at = Math.max(Date.now(), (prior?.choice?.at ?? 0) + 1)
    const closed = choice.state === 'deleted' ? undefined : prior?.closed
    // A closed thread's last turn is the one it is judged by.
    const turn = choice.turn ?? closed?.turn
    store.put({
      ...thread,
      choice: { ...choice, at, ...(turn === undefined ? {} : { turn }) },
      ...(closed ? { closed } : {})
    })
    return at
  }

  private endSnooze({ snooze }: SavedState, { pane }: ThreadIdentity): number | undefined {
    return typeof snooze === 'object' && (!('cleared' in snooze) || snooze.wokeAt !== undefined)
      ? this.deps.store.setSnooze(pane, undefined)
      : undefined
  }

  private remember(change: Change): ThreadsChangeResult {
    const token = randomUUID()
    this.changes.set(token, change)
    if (this.changes.size > MAX_CHANGES) {
      this.changes.delete([...this.changes.keys()][0] ?? '')
    }
    return { change: token }
  }
}
