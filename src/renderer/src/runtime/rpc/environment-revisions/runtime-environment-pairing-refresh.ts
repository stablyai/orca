// Main rotates pairing revisions during managed updates. First stale-revision refusal refreshes renderer catalog, letting revision-keyed subscribers reconnect and requests use current credentials.
import { hasRecentUserGestureFor } from '../calls/runtime-rpc-background-read'
import {
  snapshotRuntimeEnvironmentRegistrations,
  type RuntimeEnvironmentRegistration
} from './runtime-environment-revision'
const PAIRING_CHANGED_MESSAGE = 'Runtime environment pairing changed'

/** The registrations this read published, taken in its publishing turn. */
type CatalogSample = ReadonlyMap<string, RuntimeEnvironmentRegistration>
type CatalogRefresher = () => Promise<CatalogSample>

let refreshCatalog: CatalogRefresher | null = null
let inFlight: Promise<CatalogSample | null> | null = null
let trailing: Promise<CatalogSample | null> | null = null

export function setRuntimeEnvironmentCatalogRefresher(refresher: CatalogRefresher | null): void {
  refreshCatalog = refresher
}

// A read rejected this many times in a row is reported as a failed read rather than retried.
const MAX_REJECTED_CATALOG_READS = 3

/**
 * Installs the catalog read and the publication of what it read. `publish` returns false when the
 * catalog rejects the rows as older than a list it already published.
 */
export function setRuntimeEnvironmentCatalogSource<T extends { id: string }>(
  source: {
    list: () => Promise<readonly T[]>
    publish: (rows: readonly T[]) => boolean
  } | null
): void {
  setRuntimeEnvironmentCatalogRefresher(
    source &&
      (async () => {
        for (let rejected = 0; rejected < MAX_REJECTED_CATALOG_READS; rejected += 1) {
          const rows = await source.list()
          if (source.publish(rows)) {
            // Same turn as the publication: a queued later one cannot lend recovery its registration.
            return snapshotRuntimeEnvironmentRegistrations(rows.map(({ id }) => id))
          }
          // Rejected: a newer writer's registrations are installed, so sampling now would claim
          // them (or report its rows missing) as this read's. Read again for an admitted sample.
        }
        throw new Error('runtime environment catalog reads kept losing to newer lists')
      })
  )
}

export function runtimeEnvironmentPairingChangedError(): Error {
  return new Error(`${PAIRING_CHANGED_MESSAGE}; refresh and try again`)
}

export function isRuntimeEnvironmentPairingChangedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes(PAIRING_CHANGED_MESSAGE)
}

/** Re-reads the catalog once per burst of refusals; resolves when the new revisions are in. */
export function refreshRuntimeEnvironmentsAfterPairingChange(error: unknown): Promise<void> {
  return isRuntimeEnvironmentPairingChangedError(error)
    ? refreshRuntimeEnvironmentCatalog()
    : Promise.resolve()
}

/** One catalog re-read for every caller that learned of a new pairing at the same time. */
export async function refreshRuntimeEnvironmentCatalog(): Promise<void> {
  await refreshRuntimeEnvironmentCatalogWithResult()
}

/** The shared fresh read, with failure and an unavailable refresher reported to recovery callers. */
export function refreshRuntimeEnvironmentCatalogWithResult(): Promise<CatalogSample | null> {
  if (!refreshCatalog) {
    return Promise.resolve(null)
  }
  if (inFlight) {
    // The running read may predate this caller's change, so queue one more for the whole burst.
    trailing ??= inFlight.then(() => {
      trailing = null
      return refreshRuntimeEnvironmentCatalogWithResult()
    })
    return trailing
  }
  inFlight = readCatalog(refreshCatalog).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function readCatalog(refresh: CatalogRefresher): Promise<CatalogSample | null> {
  try {
    return await refresh()
  } catch (error) {
    console.warn('[runtime-environments] Could not re-read a re-paired environment:', error)
    return null
  }
}

/** `runtimeEnvironments.subscribe`, re-reading the catalog when the pairing changed under it. */
export function subscribeRuntimeEnvironment(
  ...[args, callbacks]: Parameters<typeof window.api.runtimeEnvironments.subscribe>
): ReturnType<typeof window.api.runtimeEnvironments.subscribe> {
  // Like a call, a stream opened while the user acts may wake an idle-stopped WSL host.
  const wake = args.wake ?? (!args.background && hasRecentUserGestureFor(args.selector))
  return observePairingRefusal(
    window.api.runtimeEnvironments.subscribe(wake ? { ...args, wake } : args, callbacks)
  )
}

/**
 * Returns `request` itself: a side branch watches for a refusal, so a successful request settles
 * on the same tick as before and the caller still sees the original rejection.
 */
export function observePairingRefusal<T>(request: Promise<T>): Promise<T> {
  request.catch((error: unknown) => {
    void refreshRuntimeEnvironmentsAfterPairingChange(error)
  })
  return request
}
