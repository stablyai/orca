import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { ClosedThread, ThreadState } from '../../../../src/shared/threads/thread-wire'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'

/** Where a thread runs, and its name there. */
export type ThreadAddress = Readonly<{
  hostId: string
  executionHost?: ExecutionHostId
  id: string
}>

/** Where a row sits: with the open threads, or under Snoozed or Done at the end. */
export type ThreadPlace = 'open' | 'snoozed' | 'done'

/** A row's thread on a computer that keeps them. Workers, bots' chats and older computers have none. */
export type RowThread = Readonly<{
  id: string
  /** `closed`: its tab is gone but the user hasn't put it aside. */
  state: ThreadState['state'] | 'closed'
  /** It can't be marked done yet. */
  running: boolean
  /** When a snooze ends, on this phone's clock. */
  until?: number
  doneAt?: number
  /** Its last activity, for one reopened since. */
  at?: number
  /** When it last came back to the list, on the computer's clock. */
  returnedAt?: number
  /** Its tab is gone: what reopens it. */
  closed?: ClosedThread
}>

/** What a change will make of a thread, shown until its computer's next list carries it. */
export type PendingThread = Pick<RowThread, 'state' | 'until' | 'doneAt'> | 'deleted'

export type ClosedThreadRow = Readonly<{ thread: ClosedThread; entry: HomeAgentEntry }>

/** A snooze whose time came reads as over even before the computer says so. */
export function rowThread(
  thread: ThreadState | ClosedThread,
  deadline: number | undefined,
  now: number,
  pending?: Exclude<PendingThread, 'deleted'>
): RowThread {
  if (pending) {
    const { until: _until, doneAt: _doneAt, ...rest } = rowThread(thread, deadline, now)
    const { state, until = Infinity } = pending
    // Undo can bring back a snooze that has ended since.
    return state === 'snoozed' && until <= now
      ? { ...rest, state: 'woke' }
      : { ...rest, ...pending }
  }
  const over = thread.state === 'snoozed' && deadline !== undefined && deadline <= now
  return {
    id: thread.id,
    state: over ? 'woke' : thread.state,
    running: 'running' in thread && thread.running === true,
    ...(thread.state === 'snoozed' && !over ? { until: deadline } : {}),
    ...(thread.doneAt === undefined ? {} : { doneAt: thread.doneAt }),
    ...(thread.at === undefined ? {} : { at: thread.at }),
    // Until its computer says when it came back, the end of the snooze is that moment, on its clock.
    ...(over
      ? { returnedAt: thread.snoozedUntil ?? deadline }
      : thread.returnedAt === undefined
        ? {}
        : { returnedAt: thread.returnedAt }),
    ...('worktreeId' in thread ? { closed: thread } : {})
  }
}

export function threadPlace(thread: RowThread | undefined): ThreadPlace {
  return thread?.state === 'snoozed' || thread?.state === 'done' ? thread.state : 'open'
}
