// The a2ui gate of each paired host: the Settings switch writes the host's own setting, and a
// remote session's desktop transcript renders under the host's preference — this client's local
// switch says nothing about it. One cached read per environment, refreshed by the host's
// settingsChanged event; a client that never opens a remote session never reads.
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onRuntimeEnvironmentsRetired } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

const READ_TIMEOUT_MS = 15_000

type Reader = (environmentId: string) => Promise<Partial<GlobalSettings> | undefined>

const defaultReader: Reader = async (environmentId) => {
  const result = await callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
    { kind: 'environment', environmentId },
    'settings.get',
    undefined,
    { timeoutMs: READ_TIMEOUT_MS }
  )
  return result.settings
}

const values = new Map<string, boolean>()
// Environments a client asked about: the reconnect refresh re-reads them even when the first
// read failed and left no cached value behind.
const watched = new Set<string>()
// One in-flight read per environment: every mounted remote Markdown block asks while the cache
// is undefined, and a settingsChanged landing mid-read must not be deduplicated away.
const pendingReads = new Map<string, Promise<void>>()
const trailingRefreshes = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
const READ_ATTEMPTS = 3

const notify = (): void => {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

/** The host's gate once read; undefined until the first read settles. */
export function hostA2uiSurfacesValue(environmentId: string): boolean | undefined {
  return values.get(environmentId)
}

export function hostA2uiSurfacesVersion(): number {
  return version
}

export function subscribeHostA2uiSurfaces(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export async function readHostA2uiSurfaces(
  environmentId: string,
  reader: Reader = defaultReader
): Promise<void> {
  watched.add(environmentId)
  const inFlight = pendingReads.get(environmentId)
  if (inFlight !== undefined) {
    trailingRefreshes.add(environmentId)
    return inFlight
  }
  const read = performRead(environmentId, reader).finally(async () => {
    pendingReads.delete(environmentId)
    if (trailingRefreshes.delete(environmentId)) {
      await readHostA2uiSurfaces(environmentId, reader)
    }
  })
  pendingReads.set(environmentId, read)
  return read
}

async function performRead(environmentId: string, reader: Reader): Promise<void> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    try {
      const settings = await reader(environmentId)
      // A settingsChanged during the read invalidated its snapshot: publishing it would enable
      // surfaces the host just disabled. The trailing refresh publishes the current setting.
      if (trailingRefreshes.has(environmentId)) {
        return
      }
      values.set(environmentId, settings?.nativeChatA2uiSurfaces === true)
      notify()
      return
    } catch {
      // An unreachable host keeps the last known value; the bounded retries cover a transient
      // rejection, and the reconnect refresh covers a settingsChanged lost to a connection gap.
    }
  }
}

/** Re-reads the gates a client watches: the settingsChanged of a connection gap never queues. */
export async function refreshHostA2uiSurfaces(environmentId: string): Promise<void> {
  if (watched.has(environmentId)) {
    await readHostA2uiSurfaces(environmentId)
  }
}

// A retired environment id can name another machine: the replacement host's own gate starts
// unknown, so the cache drops with the retirement and the next mount reads it fresh.
onRuntimeEnvironmentsRetired((environmentIds) => {
  let dropped = false
  for (const environmentId of environmentIds) {
    if (values.delete(environmentId)) {
      dropped = true
    }
  }
  if (dropped) {
    notify()
  }
})
