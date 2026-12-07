// Spawn-only launches of one chat run one at a time: each settles the chat's shared kept relay
// before spawning, so two concurrent launches would otherwise each settle it and each start an
// agent for the chat. Errors swallow into the chain, so the next launch gets the relay layer's
// own refusal instead of the earlier error. The Map entry drops when the tail settles.
const spawnOnlyLaunchSequences = new Map<string, Promise<unknown>>()

export async function withSpawnOnlyLaunchSequence<T>(
  chatKey: string,
  run: () => Promise<T>
): Promise<T> {
  const prior = spawnOnlyLaunchSequences.get(chatKey)
  const step = (prior ? prior.catch(() => undefined) : Promise.resolve()).then(() => run())
  const tail = step.catch(() => undefined)
  spawnOnlyLaunchSequences.set(chatKey, tail)
  void tail.then(() => {
    if (spawnOnlyLaunchSequences.get(chatKey) === tail) {
      spawnOnlyLaunchSequences.delete(chatKey)
    }
  })
  return step
}
