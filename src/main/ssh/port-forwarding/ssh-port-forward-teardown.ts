// Bound waiting for slow starts; their closed flag cleans up late results. Wait for closes because rebind needs the port.
const TEARDOWN_START_WAIT_MS = 3_000

/** Track pending starts/closes until settled because either may still hold its port. */
export type ForwardInTransit = {
  kind: 'starting' | 'closing'
  connectionId: string
  /** 0 while the OS picks a port for a start. */
  localPort: number
  closed: boolean
  tornDown?: boolean
  cleanupFailed?: boolean
  settled: Promise<unknown>
}

/** Wait for teardown removals, cleanup retries, and in-transit operations; propagate close/cleanup failures. */
export async function settleTeardownOperations(
  inTransit: readonly ForwardInTransit[],
  operations: readonly Promise<unknown>[]
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const startWait = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, TEARDOWN_START_WAIT_MS)
  })
  const settled = inTransit.map((forward) =>
    forward.kind === 'starting'
      ? Promise.race([
          forward.settled.catch((error) => {
            if (forward.cleanupFailed) {
              throw error
            }
          }),
          startWait
        ])
      : forward.settled
  )
  let results: PromiseSettledResult<unknown>[]
  try {
    results = await Promise.allSettled([...operations, ...settled])
  } finally {
    clearTimeout(timer)
  }
  const firstFailure = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (firstFailure) {
    throw firstFailure.reason
  }
}
