// Serialize setup through the catalog update so two connections cannot claim the same BotID.
let mutations: Promise<void> = Promise.resolve()
export function changeConnection<T>(work: () => Promise<T>): Promise<T> {
  const result = mutations.then(work)
  mutations = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
