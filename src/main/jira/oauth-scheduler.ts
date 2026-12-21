export function createJiraOAuthScheduler(refresh: (id: string) => Promise<number | null>) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let running = false

  function set(id: string, due: number | null): void {
    clearTimeout(timers.get(id))
    timers.delete(id)
    if (!running || due === null) {
      return
    }
    const timer = setTimeout(
      () => {
        void refresh(id)
          .then((next) => {
            if (timers.get(id) === timer) {
              set(id, next)
            }
          })
          .catch(() => {
            if (timers.get(id) === timer) {
              set(id, Date.now() + 60_000)
            }
          })
      },
      Math.max(1000, Math.min(2 ** 31 - 1, due - Date.now()))
    ).unref()
    timers.set(id, timer)
  }

  return {
    set,
    start(load: () => Promise<void>): () => void {
      running = true
      void load().catch(() => {})
      return () => {
        running = false
        for (const timer of timers.values()) {
          clearTimeout(timer)
        }
        timers.clear()
      }
    }
  }
}
