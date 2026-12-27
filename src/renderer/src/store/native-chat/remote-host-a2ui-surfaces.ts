// The a2ui gate of each paired host: the Settings switch writes the host's own setting, and a
// remote session's desktop transcript renders under the host's preference — this client's local
// switch says nothing about it. One cached read per environment, refreshed by the host's
// settingsChanged event; a client that never opens a remote session never reads.
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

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
const listeners = new Set<() => void>()
let version = 0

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
  try {
    const settings = await reader(environmentId)
    values.set(environmentId, settings?.nativeChatA2uiSurfaces === true)
    notify()
  } catch {
    // An unreachable host keeps the last known value; the gate falls back to the local switch.
  }
}
