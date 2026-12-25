/** Runs an async managed-stop preparation step with an AbortSignal and hard budget. */
export async function runBoundedOrcadStopPrepare(
  prepare: (signal: AbortSignal) => Promise<void>,
  budgetMs: number,
  onTimeoutMessage: string,
  controller: AbortController = new AbortController()
): Promise<'done' | 'failed' | 'timed-out'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  // Catch on the prepare promise itself so a late rejection after timeout is never unhandled.
  const preparing = Promise.resolve()
    .then(() => prepare(controller.signal))
    .then(
      () => 'done' as const,
      (error: unknown) => {
        console.error('[orcad] managed stop preparation failed:', error)
        return 'failed' as const
      }
    )
  try {
    const outcome = await Promise.race([
      preparing,
      new Promise<'timed-out'>((resolve) => {
        timer = setTimeout(
          () => {
            controller.abort()
            resolve('timed-out')
          },
          Math.max(0, budgetMs)
        )
      })
    ])
    if (outcome === 'timed-out') {
      console.error(onTimeoutMessage)
    }
    return outcome
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
    controller.abort()
  }
}
