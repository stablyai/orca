export type ShutdownOptions = {
  graceMs: number
  exit: (code: number) => void
  log: (error: unknown) => void
}

/** Every call shares one shutdown; the forced exit after graceMs is not a clean one. */
export function createShutdown(
  stop: () => Promise<void>,
  options: ShutdownOptions
): () => Promise<void> {
  let shutdown: Promise<void> | undefined
  return () => {
    shutdown ??= (async () => {
      // Why: stop() waits for live agent runs; recovery re-queues them after the next start.
      const forced = setTimeout(() => options.exit(1), options.graceMs)
      try {
        await stop()
        options.exit(0)
      } catch (error) {
        options.log(error)
        options.exit(1)
      } finally {
        clearTimeout(forced)
      }
    })()
    return shutdown
  }
}
