import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

type LocalRuntimeCapabilityObservation =
  | { state: 'unlearned' | 'pending' | 'unavailable' }
  | { state: 'known'; capabilities: readonly RuntimeCapability[] }
let observation: LocalRuntimeCapabilityObservation = { state: 'unlearned' }
let localGitBashAvailable: boolean | undefined
let localGitBashAvailableObservedAt: number | null = null
let localGitBashRefreshCount = 0
let refreshPromise: Promise<readonly RuntimeCapability[]> | null = null
const knownListeners = new Set<(capabilities: readonly RuntimeCapability[]) => void>()
const listeners = createListenerSet()

export function readLocalRuntimeCapabilityObservation(): LocalRuntimeCapabilityObservation {
  return observation
}

export const subscribeLocalRuntimeCapabilityObservation = listeners.subscribe

function publish(next: LocalRuntimeCapabilityObservation): void {
  observation = next
  listeners.notify()
}

/** Called each time a probe lands an answer, so work that needs the capabilities runs when they
 *  become known instead of being skipped while they were not. Returns the unsubscribe. */
export function subscribeLocalRuntimeCapabilitiesKnown(
  listener: (capabilities: readonly RuntimeCapability[]) => void
): () => void {
  knownListeners.add(listener)
  return () => {
    knownListeners.delete(listener)
  }
}

export function readLocalRuntimeCapabilities(): readonly RuntimeCapability[] {
  return readLocalRuntimeCapabilitiesOrUnknown() ?? []
}

/** `null` when the local runtime has not answered yet, so a routing decision can wait
 *  instead of reading an unprobed host as unsupported. */
export function readLocalRuntimeCapabilitiesOrUnknown(): readonly RuntimeCapability[] | null {
  return observation.state === 'known' ? observation.capabilities : null
}

/** Probe unknown local capabilities before awaited routing decisions so unasked hosts do not fall back to bare terminals (#19154). Ungated boot normally seeds synchronous readers; this closes residual startup/failed-probe gaps. Failed probes retain null and never reject. */
export async function ensureLocalRuntimeCapabilities(): Promise<
  readonly RuntimeCapability[] | null
> {
  const known = readLocalRuntimeCapabilitiesOrUnknown()
  if (known !== null) {
    return known
  }
  await refreshLocalRuntimeCapabilities()
  return readLocalRuntimeCapabilitiesOrUnknown()
}

/** Resolves with the capabilities once a probe lands them, probing once now; a failed probe does
 *  not end the wait, since the next probe anyone makes still answers it. `stop` drops the wait. */
export function awaitLocalRuntimeCapabilities(): {
  known: Promise<readonly RuntimeCapability[]>
  stop: () => void
} {
  let stop = (): void => {}
  const known = new Promise<readonly RuntimeCapability[]>((resolve) => {
    const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
    if (capabilities !== null) {
      resolve(capabilities)
      return
    }
    stop = subscribeLocalRuntimeCapabilitiesKnown((capabilities) => {
      stop()
      resolve(capabilities)
    })
    void refreshLocalRuntimeCapabilities()
  })
  return { known, stop: () => stop() }
}

/** `refreshLocalRuntimeCapabilities` is not `async`, so a missing or broken preload bridge would
 *  throw synchronously out of it instead of settling into the unknown state its catch owns. */
function startLocalRuntimeCapabilityProbe(): ReturnType<typeof window.api.runtime.getStatus> {
  try {
    return window.api.runtime.getStatus()
  } catch (error) {
    return Promise.reject(error)
  }
}

export function refreshLocalRuntimeCapabilities(): Promise<readonly RuntimeCapability[]> {
  const gitBashRefreshCountAtStart = localGitBashRefreshCount
  refreshPromise ??= startLocalRuntimeCapabilityProbe()
    .then((status) => {
      if (
        typeof status.gitBashAvailable === 'boolean' &&
        // A disk search that landed since this probe started is newer than the host cache it read.
        gitBashRefreshCountAtStart === localGitBashRefreshCount
      ) {
        recordLocalGitBash(status.gitBashAvailable)
      }
      const capabilities = [...(status.capabilities ?? [])]
      publish({ state: 'known', capabilities })
      knownListeners.forEach((listener) => listener(capabilities))
      return capabilities
    })
    .catch(() => {
      // A failed probe cannot revoke capabilities already declared by this local runtime.
      if (observation.state !== 'known') {
        publish({ state: 'unavailable' })
      }
      return readLocalRuntimeCapabilitiesOrUnknown() ?? []
    })
    .finally(() => {
      refreshPromise = null
    })
  if (observation.state === 'unlearned') {
    publish({ state: 'pending' })
  }
  return refreshPromise
}

function recordLocalGitBash(available: boolean): void {
  localGitBashAvailable = available
  localGitBashAvailableObservedAt = Date.now()
}

/** The host searches the disk and updates its own cache too, so both sides give the same answer. */
export async function refreshLocalGitBash(): Promise<void> {
  try {
    const available = await callRuntimeRpc<boolean>({ kind: 'local' }, 'host.gitBash.isAvailable')
    localGitBashRefreshCount += 1
    recordLocalGitBash(available)
  } catch {
    // Keep the last answer; launches fall back as before.
  }
}

export function readLocalRuntimeGitBashObservation(): {
  available: boolean | undefined
  observedAt: number | null
} {
  return { available: localGitBashAvailable, observedAt: localGitBashAvailableObservedAt }
}

export function setLocalRuntimeCapabilitiesForTests(
  capabilities: readonly RuntimeCapability[] | null,
  gitBashAvailable?: boolean,
  gitBashObservedAt?: number
): void {
  observation =
    capabilities === null
      ? { state: 'unlearned' }
      : { state: 'known', capabilities: [...capabilities] }
  localGitBashAvailable = gitBashAvailable
  localGitBashAvailableObservedAt =
    typeof gitBashAvailable === 'boolean' ? (gitBashObservedAt ?? Date.now()) : null
  refreshPromise = null
}
