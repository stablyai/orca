import { randomUUID } from 'node:crypto'
import type {
  ThreadNotificationIdentity,
  ThreadNotificationSnooze
} from '#shared/notifications/thread-snooze'
import type { ThreadsChangeRequest } from '#shared/rpc-contract/threads/threads-params'
import {
  choiceHolds,
  closedThreadDoneAt,
  findThreadRecord,
  threadKey,
  threadTurn,
  type ThreadChoice,
  type ThreadIdentity,
  type ThreadRecord
} from '#shared/threads/thread-record'
import type { ThreadChangeRefusal, ThreadsChangeResult } from '#shared/threads/thread-wire'
import {
  endedSnooze,
  snoozeBaseline,
  type ThreadRow
} from '../push/notifications/thread-notification-snoozes'
import type { DeletedChats } from '../../native-chat/chat-deletion/deleted-chats'
import type { ThreadClose } from './close-thread-pane'
import { canReopen } from './closed-thread-list'
import type { ThreadRecordStore } from './thread-record-store'

export type LocatedThread = {
  thread: ThreadIdentity
  /** Its agent's status, while it is open. */
  row?: ThreadRow
  running: boolean
  /** A slept chat can have its tab and no status. */
  hasTab: boolean
}

type SavedState = {
  choice?: ThreadChoice
  /** Done by inactivity, not by the person. */
  settled?: true
  snooze?: ThreadNotificationSnooze
}

/** The chat that holds a terminal's conversation now. */
export type AdoptingChat = {
  thread: ThreadIdentity
  /** Nothing else tells how the chat looks once its status is gone. */
  needsLook: boolean
}

type Change = {
  thread: ThreadIdentity
  madeAt: number
  /** What stood before, as far as it still held. */
  before: SavedState
  after: SavedState
}

/** Only a change someone can still undo; a restart forgets them all. */
const MAX_CHANGES = 50
/** Past the 20 s a window gets to close a terminal, so a close that is told to have failed is over. */
const CLOSE_TIMEOUT_MS = 25_000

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
      keepLook: (pane: string) => void
      forgetResumes: (thread: ThreadIdentity) => void
      workerQuestions: (pane: string) => ThreadNotificationIdentity['workerPrompts']
    }
  ) {}

  /** Changes to one thread run in the order they came: a close takes time. */
  change(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    // One thread can be named by its session or by its pane.
    const undone = request.action === 'undo' ? this.changes.get(request.expect) : undefined
    const named = undone ?? this.deps.locate(request.id)
    const key = named ? threadKey(named.thread) : request.id
    const run = (this.queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.apply(request))
    const queued = run.finally(() => {
      if (this.queues.get(key) === queued) {
        this.queues.delete(key)
      }
    })
    this.queues.set(key, queued)
    return queued
  }

  /** Undo ends with a new turn, and a Done that it ended stays ended: a later status may no longer say when that turn began. */
  noteTurn(thread: ThreadIdentity, turn: number | undefined): void {
    if (turn === undefined) {
      return
    }
    const key = this.changes.size > 0 ? threadKey(thread) : ''
    for (const [token, change] of this.changes) {
      if (turn > change.madeAt && threadKey(change.thread) === key) {
        this.changes.delete(token)
      }
    }
    const choice = findThreadRecord(this.deps.store.records(), thread)?.choice
    if (choice && choice.state !== 'open' && !choiceHolds(choice, turn)) {
      this.choose(thread, { state: 'open', turn })
    }
  }

  /** Nothing can open a deleted chat again, so no device may go on listing it. */
  dropDeletedChats(deleted: Pick<DeletedChats, 'hasSession'> | undefined): void {
    const { store } = this.deps
    const gone = Object.values(store.records()).filter(
      ({ chat, choice }) => chat && choice?.state !== 'deleted' && deleted?.hasSession(chat)
    )
    store.batch(() => gone.forEach((record) => this.retire(record)))
  }

  /** `chatOf` answers only for a thread that no terminal has open. */
  dropAdoptedTerminals(chatOf: (record: ThreadRecord) => AdoptingChat | undefined): void {
    const { store } = this.deps
    const adopted = Object.values(store.records()).flatMap((record) => {
      // A desktop that reports a later turn gives a deleted thread its look back.
      const isRetired = record.choice?.state === 'deleted' && !record.last
      const chat = record.chat || isRetired ? undefined : chatOf(record)
      return chat ? [{ record, chat }] : []
    })
    // Read before the writes: a full store can drop a chat's deletion while it takes in the others.
    const listed = adopted.filter(
      ({ chat }) => findThreadRecord(store.records(), chat.thread)?.choice?.state !== 'deleted'
    )
    store.batch(() => {
      // Retired first, so the chats' looks take their places in a full store.
      adopted.forEach(({ record }) => this.retire(record))
      listed.forEach(({ record, chat }) => this.handLook(record, chat))
    })
  }

  /** Without a look, a chat that nobody has used yet would be listed nowhere after a restart. */
  private handLook({ last }: ThreadRecord, { thread, needsLook }: AdoptingChat): void {
    const { store } = this.deps
    const known = findThreadRecord(store.records(), thread)
    const isNewer = last && last.at > (known?.last?.at ?? -Infinity)
    if (isNewer && needsLook) {
      store.put({ ...known, ...thread, last })
    }
  }

  private retire({ choice: _choice, last: _last, ...thread }: ThreadRecord): void {
    this.markDeleted(thread)
  }

  private markDeleted(thread: ThreadIdentity, turn?: number): void {
    this.choose(thread, { state: 'deleted', turn })
    this.endSnooze(thread, undefined, false)
  }

  private async apply(request: ThreadsChangeRequest): Promise<ThreadsChangeResult> {
    const { store, locate, markRead } = this.deps
    if (request.action === 'undo') {
      return this.undo(request.expect)
    }
    const { thread, row, running, hasTab } = locate(request.id) ?? refuse('thread_missing')
    if (running && request.action === 'done') {
      refuse('thread_running')
    }
    const turn = threadTurn(row)
    const before = this.saved(thread, row)
    if (row && request.action !== 'delete') {
      this.deps.keepLook(thread.pane)
    }
    let closed = false
    let after: SavedState | undefined
    switch (request.action) {
      case 'done':
        if (before.choice?.state === 'done' && !before.settled && !this.isAway(thread, row)) {
          break
        }
        this.choose(thread, { state: 'done', turn })
        this.endSnooze(thread, row, false)
        after = this.saved(thread, row)
        closed = await this.closeDone(request.id, { thread, before, after }, row)
        break
      case 'delete':
        if (hasTab && (await this.close(thread, () => true, false)) !== 'closed') {
          refuse('thread_close_failed')
        }
        this.markDeleted(thread, turn)
        this.deps.forgetResumes(thread)
        // Nothing takes a delete back: this names no change to undo.
        return { change: randomUUID() }
      case 'reopen':
        this.choose(thread, { state: 'open', turn }, true)
        break
      case 'wake':
        this.endSnooze(thread, row, true)
        break
      case 'snooze':
        if (before.choice?.state === 'done') {
          this.choose(thread, { state: 'open', turn })
        }
        store.saveSnooze(thread, !!row, {
          ...(row
            ? snoozeBaseline(row)
            : { sentAt: findThreadRecord(store.records(), thread)?.last?.at ?? 0 }),
          agent: thread.agent,
          provider: thread.provider,
          workerPrompts: row && this.deps.workerQuestions(thread.pane),
          until: Date.now() + request.forMs
        })
        if (row) {
          markRead(thread.pane)
        }
        break
    }
    // Undo refuses if a turn began while the tab was closing.
    const change = this.remember({ thread, before, after: after ?? this.saved(thread, row) })
    return { change, ...(closed ? { closed: true } : {}) }
  }

  /** A desktop can have snoozed it since it was marked done. */
  private isAway(thread: ThreadIdentity, row: ThreadRow | undefined): boolean {
    const state = this.deps.store.snoozeState(thread, row, Date.now())
    return !!state && !('returnedAt' in state && state.seen)
  }

  /** The tab goes only when nothing is lost with it; otherwise the thread stays open, marked done. */
  private async closeDone(
    id: string,
    change: Omit<Change, 'madeAt'>,
    row: ThreadRow | undefined
  ): Promise<boolean> {
    const { thread } = change
    if (!row) {
      return false
    }
    this.deps.markRead(thread.pane)
    if (!canReopen(thread)) {
      return false
    }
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
    const result = await this.close(thread, current, true)
    if (result === 'failed') {
      if (this.isLatest(change)) {
        this.restore(change)
      }
      refuse('thread_close_failed')
    }
    return result === 'closed'
  }

  private close(
    thread: ThreadIdentity,
    current: () => boolean,
    onlyIfIdle: boolean
  ): Promise<ThreadClose> {
    const closing = this.deps.close(thread, { current, onlyIfIdle }).catch((error: unknown) => {
      console.warn('[threads] could not close a thread', error)
      return 'failed' as const
    })
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<ThreadClose>((resolve) => {
      timer = setTimeout(() => resolve('failed'), CLOSE_TIMEOUT_MS)
    })
    return Promise.race([closing, late])
      .then((result) =>
        // Its pane can be gone though its host could not confirm the stop.
        result === 'failed' && !this.deps.locate(threadKey(thread))?.hasTab ? 'closed' : result
      )
      .finally(() => clearTimeout(timer))
  }

  private undo(token: string): ThreadsChangeResult {
    const change = this.changes.get(token)
    if (!change || !this.isLatest(change)) {
      return refuse('thread_changed')
    }
    this.changes.delete(token)
    // It can have been reopened in another pane since.
    const located = this.deps.locate(threadKey(change.thread))
    const { row } = located ?? {}
    const { thread } = located ?? change
    const before = this.saved(thread, row)
    if (row) {
      this.deps.keepLook(thread.pane)
    }
    this.restore({ ...change, thread })
    return { change: this.remember({ thread, before, after: this.saved(thread, row) }) }
  }

  private saved(thread: ThreadIdentity, row: ThreadRow | undefined): SavedState {
    const { store } = this.deps
    const turn = threadTurn(row)
    const record = findThreadRecord(store.records(), thread)
    const held = choiceHolds(record?.choice, turn ?? record?.last?.turn)
    const choice = held ? record?.choice : undefined
    const snooze = store.savedSnooze(thread)?.row
    const settledAt =
      record?.last && !row && choice?.state !== 'done'
        ? closedThreadDoneAt(record, Date.now(), snooze?.returnedAt, store.doneAfterMs())
        : undefined
    return settledAt === undefined
      ? { choice, snooze }
      : { choice: { state: 'done', at: settledAt }, settled: true, snooze }
  }

  /** Nothing was chosen since, and no new turn began. */
  private isLatest({ thread, after }: Pick<Change, 'thread' | 'after'>): boolean {
    const row = this.deps.locate(threadKey(thread))?.row
    const now = this.saved(thread, row)
    return now.choice?.at === after.choice?.at && now.snooze?.revision === after.snooze?.revision
  }

  private restore({ thread, before, after }: Omit<Change, 'madeAt'>): void {
    const { store, locate } = this.deps
    const { choice, snooze } = before
    if (choice?.at !== after.choice?.at) {
      const done = choice?.state === 'done'
      this.choose(thread, {
        state: done ? 'done' : 'open',
        returnedAt: choice?.returnedAt,
        // It covers no turn that the first one did not.
        ...(done ? { turn: choice.turn ?? choice.at, doneAt: choice.doneAt ?? choice.at } : {})
      })
    }
    if (snooze?.revision !== after.snooze?.revision) {
      const { agent, provider } = thread
      const none = { cleared: true as const, until: 0, agent, provider }
      const stillRuns = snooze && !('cleared' in snooze) && snooze.until > Date.now()
      // Desktops have taken the snooze by now, and must learn that it is off.
      const back = stillRuns
        ? snooze
        : { ...(snooze ? endedSnooze(snooze) : none), undone: true as const }
      store.saveSnooze(thread, !!locate(threadKey(thread))?.row, back)
    }
  }

  private choose(
    thread: ThreadIdentity,
    { state, turn, doneAt, returnedAt }: Omit<ThreadChoice, 'at'>,
    returnsNow = false
  ): void {
    const { store } = this.deps
    const prior = findThreadRecord(store.records(), thread)
    const at = Math.max(Date.now(), (prior?.choice?.at ?? 0) + 1)
    // A closed thread's last turn is the one it is judged by.
    const covers = turn ?? prior?.last?.turn
    const cameBackAt = returnsNow ? at : returnedAt
    store.put({
      ...thread,
      choice: {
        state,
        at,
        ...(covers === undefined ? {} : { turn: covers }),
        ...(doneAt === undefined ? {} : { doneAt }),
        ...(cameBackAt === undefined ? {} : { returnedAt: cameBackAt })
      },
      ...(prior?.choice?.state === 'deleted' && state !== 'deleted' ? { reopenedAt: at } : {}),
      ...(prior?.last && state !== 'deleted' ? { last: prior.last } : {})
    })
  }

  /** `returns`: the person woke it, so it lists where it came back. */
  private endSnooze(thread: ThreadIdentity, row: ThreadRow | undefined, returns: boolean): void {
    const { store } = this.deps
    const now = Date.now()
    const state = store.snoozeState(thread, row, now)
    if (!state || ('returnedAt' in state && state.seen)) {
      return
    }
    const { agent, provider } = thread
    const returnedAt = 'until' in state ? (returns ? now : undefined) : state.returnedAt
    const until = 'until' in state ? state.until : 0
    store.saveSnooze(thread, !!row, {
      cleared: true,
      until,
      agent,
      provider,
      returnedAt,
      seen: true
    })
  }

  private remember(change: Omit<Change, 'madeAt'>): string {
    const token = randomUUID()
    this.changes.set(token, { ...change, madeAt: Date.now() })
    if (this.changes.size > MAX_CHANGES) {
      this.changes.delete([...this.changes.keys()][0] ?? '')
    }
    return token
  }
}
