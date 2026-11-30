import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'

export type RemoteServerUpdateRefreshMode = {
  /** Passive mount/open: join any in-flight refresh without queuing another pass or changing options. */
  joinInFlight?: true
}

type PendingPass = {
  options: UpdateCheckOptions | undefined
  promise: Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

function normalizeCheckOptions(
  options: UpdateCheckOptions | undefined
): UpdateCheckOptions | undefined {
  return options
    ? {
        includePrerelease: Boolean(options.includePrerelease),
        includePerfPrerelease: Boolean(options.includePerfPrerelease)
      }
    : undefined
}

function createPendingPass(options: UpdateCheckOptions | undefined): PendingPass {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { options, promise, resolve, reject }
}

/**
 * Serializes remote-server update refreshes and preserves at most one bounded pending pass across
 * overlapping refreshes or update batches, while letting passive opens join in-flight checks.
 */
export function createRemoteServerUpdateRefreshQueue(deps: {
  isBatchRunning: () => boolean
  isChecking: () => boolean
  runPass: (checkOptions: UpdateCheckOptions | undefined) => Promise<void>
  onIdle: () => void
}) {
  let active = false
  let inFlight: Promise<void> | null = null
  let pending: PendingPass | null = null

  const enqueue = (options: UpdateCheckOptions | undefined): Promise<void> => {
    if (pending) {
      pending.options = options ?? pending.options
      return pending.promise
    }
    pending = createPendingPass(options)
    return pending.promise
  }

  const runLoop = (initial: PendingPass): Promise<void> => {
    active = true
    const loop = (async () => {
      let current: PendingPass | null = initial
      try {
        while (current) {
          try {
            await deps.runPass(normalizeCheckOptions(current.options))
            current.resolve()
          } catch (error) {
            current.reject(error)
          }
          // Preserve a queued pass when an update batch started meanwhile; batch finalization drains it.
          if (!pending || deps.isBatchRunning()) {
            break
          }
          current = pending
          pending = null
        }
      } finally {
        active = false
        inFlight = null
        deps.onIdle()
      }
    })()
    inFlight = loop
    return initial.promise
  }

  return {
    request(options?: UpdateCheckOptions, mode?: RemoteServerUpdateRefreshMode): Promise<void> {
      if (mode?.joinInFlight) {
        if (active) {
          return inFlight ?? Promise.resolve()
        }
        if (deps.isBatchRunning() || deps.isChecking()) {
          return Promise.resolve()
        }
      } else if (active || deps.isBatchRunning()) {
        return enqueue(options)
      } else if (deps.isChecking()) {
        return Promise.resolve()
      }
      return runLoop(createPendingPass(options))
    },

    /** Starts any pending refresh preserved while an update batch was running. */
    drainAfterBatch(): void {
      if (!pending || active || deps.isBatchRunning()) {
        return
      }
      const next = pending
      pending = null
      void runLoop(next)
    }
  }
}
