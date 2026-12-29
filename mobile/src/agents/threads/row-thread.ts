import type { ThreadState } from '../../../../src/shared/threads/thread-wire'

/** Where a row sits: with the open threads, or under Snoozed or Done at the end. */
export type ThreadPlace = 'open' | 'snoozed' | 'done'

/** A row's thread on a computer that keeps them. Workers, bots' chats and older computers have none. */
export type RowThread = Readonly<{
  id: string
  state: ThreadState['state']
  /** It can't be marked done yet. */
  running: boolean
  /** When a snooze ends, on this phone's clock. */
  until?: number
  doneAt?: number
  /** Its last activity, for one reopened since. */
  at?: number
  /** When it last came back to the list, on the computer's clock. */
  returnedAt?: number
}>

/** A snooze whose time came reads as over even before the computer says so. */
export function rowThread(
  thread: ThreadState,
  deadline: number | undefined,
  now: number
): RowThread {
  const over = thread.state === 'snoozed' && deadline !== undefined && deadline <= now
  return {
    id: thread.id,
    state: over ? 'woke' : thread.state,
    running: thread.running === true,
    ...(thread.state === 'snoozed' && !over ? { until: deadline } : {}),
    ...(thread.doneAt === undefined ? {} : { doneAt: thread.doneAt }),
    ...(thread.at === undefined ? {} : { at: thread.at }),
    // Until its computer says when it came back, the end of the snooze is that moment, on its clock.
    ...(over
      ? { returnedAt: thread.snoozedUntil ?? deadline }
      : thread.returnedAt === undefined
        ? {}
        : { returnedAt: thread.returnedAt })
  }
}

export function threadPlace(thread: RowThread | undefined): ThreadPlace {
  return thread?.state === 'snoozed' || thread?.state === 'done' ? thread.state : 'open'
}
