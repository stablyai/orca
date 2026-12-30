// Hourly cached lookup shared by release and model-requirement fetches, with bounded failure backoff.

const REFRESH_MS = 60 * 60_000
const FAILURE_RETRY_BASE_MS = 60_000
// 2^6 minutes = 64m, capped at REFRESH_MS so sustained outages never exceed hourly cadence.
const MAX_BACKOFF_SHIFT = 6

export type AgentCliLookupResult<T> = { value: T | null; fresh: boolean }

export type AgentCliCachedLookup<T> = {
  withFreshness: (options?: { onDemandTtlMs?: number }) => Promise<AgentCliLookupResult<T>>
  (options?: { onDemandTtlMs?: number }): Promise<T | null>
  /** Marks a healthy cached value stale; never shortens failure backoff or drops the last value. */
  invalidate: () => void
  /** The last value read, without asking. */
  last: () => T | null
}

/** Asks at most hourly with one request in flight; transient failures back off exponentially up to an hour while keeping the last value. */
export function createAgentCliCachedLookup<T>(
  name: string,
  fetchValue: () => Promise<T>
): AgentCliCachedLookup<T> {
  let last: { value: T | null; at: number; ttlMs: number; failures: number; stale?: true } | null =
    null
  let lookup: Promise<void> | null = null
  let gen = 0
  let lookupGen = 0
  const withFreshness = async (options?: {
    onDemandTtlMs?: number
  }): Promise<AgentCliLookupResult<T>> => {
    const targetGen = gen
    const now = Date.now()
    const ttl =
      last?.failures === 0 && options?.onDemandTtlMs !== undefined
        ? Math.min(last.ttlMs, options.onDemandTtlMs)
        : (last?.ttlMs ?? 0)
    if (!last || now < last.at || (last.failures === 0 && last.stale) || now - last.at >= ttl) {
      const startedGen = gen
      if (!lookup) {
        lookupGen = startedGen
      }
      lookup ??= Promise.resolve()
        .then(fetchValue)
        .then((value) => {
          last = {
            value,
            at: Date.now(),
            ttlMs: REFRESH_MS,
            failures: 0,
            ...(startedGen !== gen ? { stale: true } : {})
          }
        })
        .catch((error: unknown) => {
          const failures = (last?.failures ?? 0) + 1
          const ttlMs = Math.min(
            REFRESH_MS,
            FAILURE_RETRY_BASE_MS * 2 ** Math.min(failures - 1, MAX_BACKOFF_SHIFT)
          )
          last = { value: last?.value ?? null, at: Date.now(), ttlMs, failures }
          console.warn(`[agent-cli-update] ${name} lookup failed:`, error)
        })
        .finally(() => {
          lookup = null
        })
      const joinedGen = lookupGen
      await lookup
      if (joinedGen < targetGen && last?.failures === 0 && last.stale) {
        return withFreshness(options)
      }
    }
    return { value: last?.value ?? null, fresh: last?.failures === 0 && !last.stale }
  }
  const read = async (options?: { onDemandTtlMs?: number }) => (await withFreshness(options)).value
  read.withFreshness = withFreshness
  read.last = () => last?.value ?? null
  read.invalidate = () => {
    gen += 1
    if (last && last.failures === 0) {
      last.stale = true
    }
  }
  return read
}
