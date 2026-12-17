// Acquire before the bot controller queue, never from a queued edit. A binding spans
// both the catalog and credential file, so deletion and startup repair must participate too.
let mutations: Promise<void> = Promise.resolve()
export function changeConnection<T>(work: () => Promise<T>): Promise<T> {
  const result = mutations.then(work)
  mutations = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
