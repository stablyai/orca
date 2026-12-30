import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import {
  downloadHostOrcaUpdate,
  recheckHostOrcaUpdate,
  readHostOrcaUpdateState,
  refreshHostOrcaRestartImpact,
  restartHostOrcaUpdate,
  type HostOrcaRestartImpact
} from './host-orca-update'
import { createKeyedUpdateListeners } from './keyed-update-listeners'

const QUIET_LOOK_MS = 15_000

/** Updates whose restart waits until nothing it would stop is running. */
const waiting = new Set<string>()
const listeners = createKeyedUpdateListeners()

export const subscribeHostOrcaUpdateWaiting = listeners.subscribeKey
export const isHostOrcaUpdateWaiting = (key: string): boolean => waiting.has(key)

function setWaiting(key: string, on: boolean): void {
  if (waiting.has(key) !== on) {
    if (on) {
      waiting.add(key)
    } else {
      waiting.delete(key)
    }
    listeners.notify([key])
  }
}

function stopsNothing(impact: HostOrcaRestartImpact | null): boolean {
  return (
    impact?.state === 'ready' &&
    impact.impact.chats.length === 0 &&
    impact.impact.terminalPtyIds.length === 0 &&
    (impact.impact.plainSshTerminals ?? []).length === 0
  )
}

async function restartIfQuiet(connections: RpcClientContextValue, key: string): Promise<void> {
  const { entry, impact } = readHostOrcaUpdateState(key)
  if (entry?.phase === 'downloaded' && stopsNothing(impact)) {
    setWaiting(key, false)
    await restartHostOrcaUpdate(connections, key)
  }
}

/** The whole update from one tap: it stops to ask only when the restart would stop something. */
async function runHostOrcaUpdate(
  connections: RpcClientContextValue,
  key: string,
  name: string
): Promise<void> {
  await downloadHostOrcaUpdate(connections, key, name)
  await restartIfQuiet(connections, key)
}

/** Opening an update's sheet starts it, or shows where it already is. */
export function openHostOrcaUpdate(
  connections: RpcClientContextValue,
  key: string,
  name: string
): void {
  const { entry } = readHostOrcaUpdateState(key)
  if (!entry) {
    void runHostOrcaUpdate(connections, key, name)
  } else if (entry.phase === 'downloaded' && !waiting.has(key)) {
    // The question names what's running now, not when the download finished.
    void refreshHostOrcaRestartImpact(connections, key).then(() => restartIfQuiet(connections, key))
  }
}

/** Restarts once nothing would be stopped. It looks while the app is open; a computer that updates itself doesn't need it. */
async function restartHostOrcaUpdateWhenQuiet(
  connections: RpcClientContextValue,
  key: string
): Promise<void> {
  if (waiting.has(key)) {
    return
  }
  setWaiting(key, true)
  while (waiting.has(key)) {
    await new Promise((resolve) => setTimeout(resolve, QUIET_LOOK_MS))
    if (!waiting.has(key)) {
      return
    }
    if (readHostOrcaUpdateState(key).entry?.phase !== 'downloaded') {
      setWaiting(key, false)
      return
    }
    await refreshHostOrcaRestartImpact(connections, key)
    await restartIfQuiet(connections, key)
  }
}

/** Restarts now, over whatever the sheet named. */
function restartHostOrcaUpdateNow(connections: RpcClientContextValue, key: string): void {
  setWaiting(key, false)
  void restartHostOrcaUpdate(connections, key)
}

/** What an update sheet's buttons do, for whichever screen shows it. */
export function hostOrcaUpdateSheetActions(
  connections: RpcClientContextValue,
  key: string,
  name: string
) {
  return {
    onUpdate: () => void runHostOrcaUpdate(connections, key, name),
    onRecheck: () => void recheckHostOrcaUpdate(connections, key, name),
    onRestartNow: () => restartHostOrcaUpdateNow(connections, key),
    onRestartWhenQuiet: () => void restartHostOrcaUpdateWhenQuiet(connections, key)
  }
}
