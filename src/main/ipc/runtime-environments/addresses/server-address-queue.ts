let work: Promise<unknown> = Promise.resolve()

/** Reads and changes run one at a time, so a slow check can't save over a newer list. */
export function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const next = work.then(task, task)
  work = next.catch(() => undefined)
  return next
}
