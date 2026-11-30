import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'

export type RemoteServerUpdateRefreshMode = {
  /** Passive mount/open: join any in-flight refresh without queuing another pass or changing options. */
  joinInFlight?: true
  /** Scope this refresh to specific server IDs so unrelated servers remain untouched. */
  environmentIds?: readonly string[]
}

type RefreshPurpose = 'plain' | 'explicit'

type PendingPass = {
  purpose: RefreshPurpose
  options: UpdateCheckOptions | undefined
  /** null refreshes all listed servers; a set scopes the pass to those environment IDs. */
  environmentIds: ReadonlySet<string> | null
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

function normalizeScope(environmentIds: readonly string[] | undefined): ReadonlySet<string> | null {
  return environmentIds === undefined ? null : new Set(environmentIds)
}

function mergeScope(
  current: ReadonlySet<string> | null,
  incoming: ReadonlySet<string> | null
): ReadonlySet<string> | null {
  if (current === null || incoming === null) {
    return null
  }
  return new Set([...current, ...incoming])
}

function createPendingPass(
  options: UpdateCheckOptions | undefined,
  environmentIds: ReadonlySet<string> | null
): PendingPass {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return {
    purpose: options ? 'explicit' : 'plain',
    options,
    environmentIds,
    promise,
    resolve,
    reject
  }
}

/**
 * Serializes remote-server update refreshes in a bounded queue (at most one plain status pass and
 * one explicit channel-check pass) so mixed callers never inherit each other's options or errors,
 * passive opens join in-flight work, and pending passes survive overlapping update batches.
 */
export function createRemoteServerUpdateRefreshQueue(deps: {
  isBatchRunning: () => boolean
  isChecking: () => boolean
  runPass: (
    checkOptions: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null
  ) => Promise<void>
  onIdle: () => void
}) {
  let active = false
  let inFlight: Promise<void> | null = null
  const pending: PendingPass[] = []

  const enqueue = (
    options: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null
  ): Promise<void> => {
    const purpose: RefreshPurpose = options ? 'explicit' : 'plain'
    const existing = pending.find((item) => item.purpose === purpose)
    if (existing) {
      if (purpose === 'explicit') {
        existing.options = options
      }
      existing.environmentIds = mergeScope(existing.environmentIds, environmentIds)
      return existing.promise
    }
    const next = createPendingPass(options, environmentIds)
    pending.push(next)
    return next.promise
  }

  const runLoop = (initial: PendingPass): Promise<void> => {
    active = true
    let finishLoop!: () => void
    // Assign before runPass runs synchronously so re-entrant joinInFlight callers see this promise.
    inFlight = new Promise<void>((resolve) => {
      finishLoop = resolve
    })
    void (async () => {
      let current: PendingPass | null = initial
      try {
        while (current) {
          try {
            await deps.runPass(normalizeCheckOptions(current.options), current.environmentIds)
            current.resolve()
          } catch (error) {
            current.reject(error)
          }
          // Preserve queued passes when an update batch started meanwhile; batch finalization drains them.
          if (pending.length === 0 || deps.isBatchRunning()) {
            break
          }
          current = pending.shift() ?? null
        }
      } finally {
        active = false
        inFlight = null
        deps.onIdle()
        finishLoop()
      }
    })()
    return initial.promise
  }

  return {
    request(options?: UpdateCheckOptions, mode?: RemoteServerUpdateRefreshMode): Promise<void> {
      const scope = normalizeScope(mode?.environmentIds)
      if (mode?.joinInFlight) {
        if (active) {
          return inFlight ?? Promise.resolve()
        }
        if (deps.isBatchRunning() || deps.isChecking()) {
          return Promise.resolve()
        }
      } else if (active || deps.isBatchRunning()) {
        return enqueue(options, scope)
      } else if (deps.isChecking()) {
        return Promise.resolve()
      }
      return runLoop(createPendingPass(options, scope))
    },

    /** Starts any pending refresh preserved while an update batch was running. */
    drainAfterBatch(): void {
      if (pending.length === 0 || active || deps.isBatchRunning()) {
        return
      }
      const next = pending.shift()
      if (next) {
        void runLoop(next)
      }
    }
  }
}
