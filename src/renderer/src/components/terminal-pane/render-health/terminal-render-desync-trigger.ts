import type { ManualSnapshot } from './terminal-render-desync-snapshot'
import type * as SentinelModule from './terminal-render-desync-sentinel'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { forEachLivePaneForDesyncSentinel } from '@/lib/pane-manager/pane-manager-registry'

/** Opt-in Cmd/Ctrl+click samples divergence for 10s; add Shift for immediate capture without detection/recovery. Enable through localStorage or the live hidden-experimental toggle. */
export const RENDER_DESYNC_SENTINEL_FLAG = 'orca:render-desync-sentinel'

type Sentinel = typeof SentinelModule

let sentinel: Sentinel | undefined
let clickListener: ((event: MouseEvent) => void) | null = null
let sessionArmedOverride: boolean | null = null
const pendingSnapshots = new Set<ManualSnapshot>()

export function maybeStartTerminalRenderDesyncSentinel(): void {
  if (!isTerminalRenderDesyncSentinelArmed()) {
    return
  }
  installClickListener()
}

function installClickListener(): void {
  if (clickListener != null) {
    return
  }
  const listener = (event: MouseEvent): void => {
    const isMac = navigator.userAgent.includes('Mac')
    if (event.button !== 0 || (isMac ? !event.metaKey : !event.ctrlKey)) {
      return
    }
    const target = event.target
    if (!(target instanceof Node)) {
      return
    }
    const manual = event.shiftKey
    forEachLivePaneForDesyncSentinel((paneKey, pane, manager) => {
      const { terminal } = pane
      if (
        typeof terminal !== 'object' ||
        terminal === null ||
        !('element' in terminal) ||
        !(terminal.element instanceof Node) ||
        !terminal.element.contains(target)
      ) {
        return
      }
      // A redraw during import can erase the evidence before the next frame.
      const snapshot = manual ? manager.snapshotManualRenderDesync?.(paneKey, terminal) : undefined
      if (manual && !snapshot) {
        return
      }
      void captureWhenLoaded(listener, paneKey, terminal, snapshot).catch(warnLoadFailed)
    })
  }
  clickListener = listener
  document.addEventListener('mouseup', listener, true)
  void loadSentinel().catch(warnLoadFailed)
  console.warn('[terminal] render-desync sentinel armed (10s post-link bursts + ⇧-capture)')
}

// A cold first click belongs only to this arming and this live terminal.
async function captureWhenLoaded(
  listener: (event: MouseEvent) => void,
  paneKey: string,
  terminal: unknown,
  snapshot?: ManualSnapshot
): Promise<void> {
  const stillLive = (): boolean => {
    let found = false
    if (clickListener === listener) {
      forEachLivePaneForDesyncSentinel((key, pane) => {
        if (key === paneKey && pane.terminal === terminal) {
          found = true
        }
      })
    }
    return found
  }
  try {
    let implementation = sentinel
    if (!implementation) {
      if (snapshot) {
        pendingSnapshots.add(snapshot)
      }
      implementation = await loadChunkWithRetry(loadSentinel, {
        reloadKey: 'terminal-render-desync',
        // Reloading would destroy the broken frame before evidence can be saved.
        canRecover: () => false
      })
      if (!stillLive()) {
        return
      }
    }
    if (snapshot) {
      implementation.persistManualRenderDesync(snapshot.entry)
      pendingSnapshots.delete(snapshot)
    } else {
      implementation.startRenderDesyncSampleBurst(terminal)
    }
  } finally {
    if (snapshot && pendingSnapshots.delete(snapshot)) {
      snapshot.discard()
    }
  }
}

async function loadSentinel(): Promise<Sentinel> {
  sentinel = await import('./terminal-render-desync-sentinel')
  return sentinel
}

function warnLoadFailed(error: unknown): void {
  console.warn('[terminal] render-desync sentinel failed to load', error)
}

export function isTerminalRenderDesyncSentinelArmed(): boolean {
  if (sessionArmedOverride != null) {
    return sessionArmedOverride
  }
  try {
    return globalThis.localStorage?.getItem(RENDER_DESYNC_SENTINEL_FLAG) === '1'
  } catch {
    return false
  }
}

/** Persist and toggle capture gestures live; content-free weight/reveal probes remain always on independently. */
export function setTerminalRenderDesyncSentinelArmed(armed: boolean): void {
  try {
    const storage = globalThis.localStorage
    if (!storage) {
      sessionArmedOverride = armed
    } else if (armed) {
      storage.setItem(RENDER_DESYNC_SENTINEL_FLAG, '1')
      sessionArmedOverride = null
    } else {
      storage.removeItem(RENDER_DESYNC_SENTINEL_FLAG)
      sessionArmedOverride = null
    }
  } catch {
    sessionArmedOverride = armed
  }
  if (armed) {
    installClickListener()
  } else {
    removeClickListener()
    sentinel?.stopRenderDesyncSampleBurst()
  }
}

function removeClickListener(): void {
  if (clickListener != null) {
    document.removeEventListener('mouseup', clickListener, true)
    clickListener = null
    pendingSnapshots.forEach((snapshot) => snapshot.discard())
    pendingSnapshots.clear()
  }
}

if (import.meta !== undefined && import.meta.hot) {
  // Dispose stale gesture closures on Vite replacement without requiring a full reload.
  import.meta.hot.dispose(() => {
    removeClickListener()
    sentinel?.stopRenderDesyncSampleBurst()
  })
}
