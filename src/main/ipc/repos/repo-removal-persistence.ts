export async function flushRepoRemovalAndNotify(
  flush: (options: { drainToStableGeneration: false }) => Promise<void>,
  flushOverlay: () => void,
  afterMutation: () => void
): Promise<void> {
  let persistenceError: unknown
  try {
    flushOverlay()
  } catch (error) {
    persistenceError = error
  }
  try {
    await flush({ drainToStableGeneration: false })
  } catch (error) {
    persistenceError ??= error
  } finally {
    afterMutation()
  }
  if (persistenceError !== undefined) {
    throw persistenceError
  }
}
