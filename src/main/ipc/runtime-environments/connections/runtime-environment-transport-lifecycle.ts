import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'

const listeners = new Set<(environmentId: string) => void>()

/** Hears every new cached transport (socket, status owner, browser lease) a server gains, so a call
 *  that resolved its server before the server was removed cannot leave one redialing it. */
export function onRuntimeEnvironmentTransportCreated(
  listener: (environmentId: string) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteRuntimeEnvironmentTransportCreated(environmentId: string): void {
  // Each listener on its own, and never into the caller that opened the transport.
  for (const listener of listeners) {
    try {
      listener(environmentId)
    } catch (error) {
      console.warn('[runtime-environments] transport creation listener failed:', error)
    }
  }
}

/** Whether a server may be dialed now; `redial` asks for a registry read begun after the call. */
type DialAdmission = (environmentId: string, redial: boolean) => Promise<boolean>

let dialAdmission: DialAdmission | null = null

/** The removal watch answers admissions; without one (tests, a host that never installs it) every
 *  dial goes ahead as before. */
export function provideRuntimeEnvironmentDialAdmission(admission: DialAdmission): () => void {
  dialAdmission = admission
  return () => {
    if (dialAdmission === admission) {
      dialAdmission = null
    }
  }
}

/** Every dial to a paired server asks first, so a removed server's socket stops at the next dial
 *  instead of redialing until the watch's read closes it. */
export function admitRuntimeEnvironmentDial(
  environmentId: string,
  redial: boolean
): Promise<boolean> {
  return dialAdmission ? dialAdmission(environmentId, redial) : Promise.resolve(true)
}

export const RUNTIME_ENVIRONMENT_REMOVED_ERROR_CODE = 'runtime_environment_removed'

export function runtimeEnvironmentRemovedError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    RUNTIME_ENVIRONMENT_REMOVED_ERROR_CODE,
    'This server was removed from the saved list.'
  )
}

/** The refusal a dial to this server gets, or null when it may go ahead. */
export async function runtimeEnvironmentDialRefusal(
  environmentId: string,
  redial: boolean
): Promise<RemoteRuntimeClientError | null> {
  return (await admitRuntimeEnvironmentDial(environmentId, redial))
    ? null
    : runtimeEnvironmentRemovedError()
}

/** Subscription options that make every dial of such a transport (a browser lease or network
 *  route) ask first, so a removed server's one stops at its next dial instead of reconnecting. */
export function runtimeEnvironmentDialSubscription(environmentId: string): {
  prepareDial: () => Promise<Error | null>
} {
  return { prepareDial: () => runtimeEnvironmentDialRefusal(environmentId, true) }
}

/** A new transport's first dial asks first; refused, `drop` forgets it and the caller hears why. */
export async function dialOnceAdmitted<T>(
  environmentId: string,
  dial: () => Promise<T>,
  drop: () => void
): Promise<T> {
  if (await admitRuntimeEnvironmentDial(environmentId, false)) {
    return await dial()
  }
  drop()
  throw runtimeEnvironmentRemovedError()
}

/** Closes and forgets a server's cached transport; one whose close throws stays cached (unless
 *  replaced meanwhile), so the removal watch's retry can finish what the close left undone. */
export function closeCachedOrKeepForRetry<T>(
  cache: Map<string, T>,
  environmentId: string,
  close: (cached: T) => void
): void {
  const cached = cache.get(environmentId)
  if (cached === undefined) {
    return
  }
  cache.delete(environmentId)
  try {
    close(cached)
  } catch (error) {
    if (!cache.has(environmentId)) {
      cache.set(environmentId, cached)
    }
    throw error
  }
}

export function closeCachedConnection(
  cache: Map<string, { connection: { close: () => void } }>,
  environmentId: string
): void {
  closeCachedOrKeepForRetry(cache, environmentId, (cached) => cached.connection.close())
}

export { runEveryStep as runEveryClose } from '../../../../shared/remote-runtime/run-every-step'
