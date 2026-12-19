const queues = new Map<string, Promise<unknown>>()

/** One queue per dispatch shared by every reason a host stops or resumes its agent (a wake, a lost
 *  gateway): each decision and the signal it sends finish before the next decision for that work, so a
 *  late resume can never land after a freeze decided after it. */
export function withDispatchSignalLock<T>(dispatchId: string, run: () => Promise<T>): Promise<T> {
  const previous = queues.get(dispatchId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(run)
  queues.set(dispatchId, next)
  void next
    .finally(() => {
      if (queues.get(dispatchId) === next) {
        queues.delete(dispatchId)
      }
    })
    .catch(() => undefined)
  return next
}
