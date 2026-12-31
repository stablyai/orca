import {
  isRuntimeServerTooOld,
  runtimeCompatibility
} from '#shared/execution-host/runtime-execution-host-health'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { assertRuntimeStatusCompatible } from './runtime-protocol-compat'

type HostStatusSource = {
  read: (environmentId: string) => RuntimeEnvironmentStatus | undefined
  subscribeChanges: (listener: (change: { ids: ReadonlySet<string> }) => void) => void
}

let readStatus: HostStatusSource['read'] = () => undefined
const refused = new Set<string>()
const refusedListeners = new Set<(environmentId: string) => void>()
const acceptedListeners = new Set<(environmentId: string) => void>()

/** From the last verified status only, so it costs no request and a server not known yet is let through. */
export function isServerTooOld(environmentId: string): boolean {
  return isRuntimeServerTooOld(readStatus(environmentId))
}

/** Why nothing may be sent to this server, or null. Every terminal stream asks this before it opens. */
export function serverTooOldError(environmentId: string): Error | null {
  const entry = readStatus(environmentId)
  const status = lastVerifiedRuntimeStatus(entry)
  if (status && isRuntimeServerTooOld(entry)) {
    try {
      assertRuntimeStatusCompatible(status, environmentId)
    } catch (error) {
      return error instanceof Error ? error : null
    }
  }
  return null
}

/** Every call of a remote pane and every terminal or session action goes through here. */
export const callAcceptedServer: typeof window.api.runtimeEnvironments.call = (request) => {
  const refusal = serverTooOldError(request.selector)
  return refusal ? Promise.reject(refusal) : window.api.runtimeEnvironments.call(request)
}

/** The server answered as too old, maybe again: whatever is open to it must close. */
export function onServerRefused(listener: (environmentId: string) => void): void {
  refusedListeners.add(listener)
}

/** A refused server answered as a newer one. */
export function onRefusedServerAccepted(listener: (environmentId: string) => void): void {
  acceptedListeners.add(listener)
}

// Registered by the store: importing it here would close an import cycle.
export function registerHostStatusSource(source: HostStatusSource): void {
  readStatus = source.read
  source.subscribeChanges(({ ids }) => {
    for (const id of ids) {
      if (isServerTooOld(id)) {
        // Every time: a pane may have attached while the status was forgotten (disconnected, paired again).
        refused.add(id)
        refusedListeners.forEach((listener) => listener(id))
      } else if (
        // Disconnected or refusing us is no answer: wait for a newer one.
        runtimeCompatibility(lastVerifiedRuntimeStatus(readStatus(id)))?.kind === 'ok' &&
        refused.delete(id)
      ) {
        acceptedListeners.forEach((listener) => listener(id))
      }
    }
  })
}
