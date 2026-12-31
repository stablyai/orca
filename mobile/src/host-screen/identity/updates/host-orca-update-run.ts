import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import {
  downloadHostOrcaUpdate,
  recheckHostOrcaUpdate,
  readHostOrcaUpdateState,
  refreshHostOrcaRestartImpact,
  restartHostOrcaUpdate,
  type HostOrcaRestartImpact
} from './host-orca-update'
import { isUpdateTargetConnected } from './host-orca-update-transport'
import { createKeyedUpdateListeners } from './keyed-update-listeners'

const QUIET_LOOK_MS = 15_000

/** The list on screen when the wait was chosen: all that Restart now may stop without asking again. */
type QuietWait = { accepted: HostOrcaRestartImpact | null; restartNow: boolean }

/** Updates whose restart waits until nothing it would stop is running. */
const waiting = new Map<string, QuietWait>()
const listeners = createKeyedUpdateListeners()

export const subscribeHostOrcaUpdateWaiting = listeners.subscribeKey
export const isHostOrcaUpdateWaiting = (key: string): boolean =>
  waiting.has(key) && readHostOrcaUpdateState(key).entry?.phase === 'downloaded'

function stopWaiting(key: string): void {
  if (waiting.delete(key)) {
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
    await restartHostOrcaUpdate(connections, key, impact)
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

/** Opening an update's sheet starts it, or shows where it already is; out of reach, it only shows. */
export function openHostOrcaUpdate(
  connections: RpcClientContextValue,
  key: string,
  name: string
): void {
  const { entry } = readHostOrcaUpdateState(key)
  if (!isUpdateTargetConnected(connections, key)) {
    return
  }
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
  const wait: QuietWait = { accepted: readHostOrcaUpdateState(key).impact, restartNow: false }
  const stillWaiting = (): boolean => waiting.get(key) === wait
  waiting.set(key, wait)
  listeners.notify([key])
  while (isHostOrcaUpdateWaiting(key)) {
    await new Promise((resolve) => setTimeout(resolve, QUIET_LOOK_MS))
    if (!stillWaiting()) {
      return
    }
    await refreshHostOrcaRestartImpact(connections, key)
    if (!stillWaiting()) {
      return
    }
    // Work that starts at the last moment refuses the restart, and the wait goes on.
    await restartIfQuiet(connections, key)
    if (!stillWaiting()) {
      return
    }
    if (wait.restartNow && isHostOrcaUpdateWaiting(key)) {
      restartHostOrcaUpdateNow(connections, key)
      return
    }
  }
  stopWaiting(key)
}

/** Restarts now, over what the sheet named; anything newer is named first. */
function restartHostOrcaUpdateNow(connections: RpcClientContextValue, key: string): void {
  const wait = waiting.get(key)
  if (wait && readHostOrcaUpdateState(key).busy) {
    // The wait is trying a restart right now; if that is refused, this one follows.
    wait.restartNow = true
    return
  }
  stopWaiting(key)
  void (wait
    ? restartHostOrcaUpdate(connections, key, wait.accepted)
    : restartHostOrcaUpdate(connections, key))
}

/** What an update sheet's buttons do, for whichever screen shows it. */
export function hostOrcaUpdateSheetActions(
  connections: RpcClientContextValue,
  key: string,
  name: string
) {
  return {
    onUpdate: () => void runHostOrcaUpdate(connections, key, name),
    onRecheck: () =>
      void recheckHostOrcaUpdate(connections, key, name).then(() =>
        restartIfQuiet(connections, key)
      ),
    onRestartNow: () => restartHostOrcaUpdateNow(connections, key),
    onRestartWhenQuiet: () => void restartHostOrcaUpdateWhenQuiet(connections, key)
  }
}
