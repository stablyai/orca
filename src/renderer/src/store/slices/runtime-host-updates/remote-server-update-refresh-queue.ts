import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'

export type RemoteServerUpdateRefreshMode = {
  /**
   * Passive mount/open:
   * - `true`: join any in-flight refresh without queuing another pass or changing options.
   * - `'full'`: join an in-flight full-inventory refresh; if only a scoped refresh is active,
   *   queue a full pass instead of adopting the scoped result.
   */
  joinInFlight?: true | 'full'
  /** Scope this refresh to specific server IDs so unrelated servers remain untouched. */
  environmentIds?: readonly string[]
  /** Preserve failure details and active explicit channel results across routine status observations. */
  preserveFailureDetails?: boolean
}

export type RemoteServerUpdateRefreshPassOutcome<TResult> = {
  result: TResult
  deferredIds?: readonly string[]
}

type RefreshPurpose = 'plain' | 'explicit'

type PendingPass<TResult> = {
  purpose: RefreshPurpose
  options: UpdateCheckOptions | undefined
  /** null refreshes all listed servers; a set scopes the pass to those environment IDs. */
  environmentIds: ReadonlySet<string> | null
  preserveFailureDetails: boolean
  promise: Promise<TResult | undefined>
  resolve: (value: TResult | undefined) => void
  reject: (error: unknown) => void
}

function normalizeCheckOptions(
  options: UpdateCheckOptions | undefined
): UpdateCheckOptions | undefined {
  return options
    ? {
        includePrerelease: Boolean(options.includePrerelease),
        includePerfPrerelease: Boolean(options.includePerfPrerelease),
        ...(options.ignoreUpdateDelay !== undefined
          ? { ignoreUpdateDelay: Boolean(options.ignoreUpdateDelay) }
          : {})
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

function createPendingPass<TResult>(
  options: UpdateCheckOptions | undefined,
  environmentIds: ReadonlySet<string> | null,
  preserveFailureDetails: boolean
): PendingPass<TResult> {
  let resolve!: (value: TResult | undefined) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<TResult | undefined>((res, rej) => {
    resolve = res
    reject = rej
  })
  return {
    purpose: options ? 'explicit' : 'plain',
    options,
    environmentIds,
    preserveFailureDetails,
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
export function createRemoteServerUpdateRefreshQueue<TResult = void>(deps: {
  isBatchRunning: () => boolean
  isChecking: () => boolean
  runPass: (
    checkOptions: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null,
    preserveFailureDetails: boolean
  ) => Promise<RemoteServerUpdateRefreshPassOutcome<TResult>>
  mergeDeferredResult?: (first: TResult, followUp: TResult, wasFullPass: boolean) => TResult
  onIdle: () => void
}) {
  let active = false
  let inFlight: Promise<TResult | undefined> | null = null
  let inFlightIsFull = false
  const pending: PendingPass<TResult>[] = []

  const enqueue = (
    options: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null,
    preserveFailureDetails: boolean,
    preserveExistingOptions = false
  ): Promise<TResult | undefined> => {
    const purpose: RefreshPurpose = options ? 'explicit' : 'plain'
    const existing = pending.find((item) => item.purpose === purpose)
    if (existing) {
      if (purpose === 'explicit') {
        if (!preserveExistingOptions) {
          existing.options = options
        }
      } else {
        existing.preserveFailureDetails = existing.preserveFailureDetails && preserveFailureDetails
      }
      existing.environmentIds = mergeScope(existing.environmentIds, environmentIds)
      return existing.promise
    }
    const next = createPendingPass<TResult>(options, environmentIds, preserveFailureDetails)
    pending.push(next)
    return next.promise
  }

  const runLoop = (initial: PendingPass<TResult>): Promise<TResult | undefined> => {
    active = true
    // Assign before runPass runs synchronously so re-entrant joinInFlight callers see this promise.
    inFlight = initial.promise
    inFlightIsFull = initial.environmentIds === null
    void (async () => {
      let current: PendingPass<TResult> | null = initial
      try {
        while (current) {
          inFlight = current.promise
          inFlightIsFull = current.environmentIds === null
          let deferred: readonly string[] | undefined
          let passResult: TResult | undefined
          try {
            const outcome = await deps.runPass(
              normalizeCheckOptions(current.options),
              current.environmentIds,
              current.preserveFailureDetails
            )
            passResult = outcome.result
            deferred =
              current.options && outcome.deferredIds && outcome.deferredIds.length > 0
                ? outcome.deferredIds
                : undefined
          } catch (error) {
            current.reject(error)
            if (pending.length === 0 || deps.isBatchRunning()) {
              break
            }
            current = pending.shift() ?? null
            continue
          }
          if (deferred) {
            const { resolve, reject } = current
            const firstResult = passResult
            const wasFullPass = current.environmentIds === null
            const queued = enqueue(current.options, new Set(deferred), false, true)
            queued.then(
              (followUp) =>
                resolve(
                  followUp !== undefined && firstResult !== undefined && deps.mergeDeferredResult
                    ? deps.mergeDeferredResult(firstResult, followUp, wasFullPass)
                    : followUp
                ),
              reject
            )
          } else {
            current.resolve(passResult)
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
        inFlightIsFull = false
        deps.onIdle()
      }
    })()
    return initial.promise
  }

  return {
    request(
      options?: UpdateCheckOptions,
      mode?: RemoteServerUpdateRefreshMode
    ): Promise<TResult | undefined> {
      const scope = normalizeScope(mode?.environmentIds)
      const preserveFailureDetails = Boolean(mode?.preserveFailureDetails)
      if (mode?.joinInFlight) {
        if (active) {
          if (mode.joinInFlight === true || inFlightIsFull) {
            return inFlight ?? Promise.resolve(undefined)
          }
          return enqueue(options, scope, preserveFailureDetails)
        }
        if (deps.isBatchRunning() || deps.isChecking()) {
          return Promise.resolve(undefined)
        }
      } else if (active || deps.isBatchRunning()) {
        return enqueue(options, scope, preserveFailureDetails)
      } else if (deps.isChecking()) {
        return Promise.resolve(undefined)
      }
      return runLoop(createPendingPass<TResult>(options, scope, preserveFailureDetails))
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
