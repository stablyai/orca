import {
  MAX_EVIDENCE_ENTRIES,
  snapshotManualRenderDesync,
  type SentinelSnapshot
} from './terminal-render-desync-snapshot'
import type * as SentinelModule from './terminal-render-desync-sentinel'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { forEachLivePaneForDesyncSentinel } from '@/lib/pane-manager/pane-manager-registry'
import {
  RENDER_DESYNC_SENTINEL_FLAG,
  readRenderDesyncSentinelFlag
} from './terminal-render-desync-flag'

type Sentinel = typeof SentinelModule

let sentinel: Sentinel | undefined
let loading: Promise<Sentinel> | undefined
let clickListener: ((event: MouseEvent) => void) | null = null
let sessionArmedOverride: boolean | null = null
const pendingSnapshots = new Map<string, SentinelSnapshot>()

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
    forEachLivePaneForDesyncSentinel((paneKey, pane) => {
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
      if (manual) {
        if (
          pendingSnapshots.has(paneKey) ||
          pendingSnapshots.size >= MAX_EVIDENCE_ENTRIES ||
          sentinel?.canCaptureRenderDesync(paneKey) === false
        ) {
          console.warn(
            `[terminal] manual desync capture skipped for ${paneKey}: budget or in flight`
          )
          return
        }
        // A redraw during import can erase the evidence before the next frame.
        const snapshot = snapshotManualRenderDesync(paneKey, terminal)
        if (!snapshot) {
          return
        }
        pendingSnapshots.set(paneKey, snapshot)
      }
      void captureWhenLoaded(listener, paneKey, terminal, manual).catch(warnLoadFailed)
    })
  }
  clickListener = listener
  document.addEventListener('mouseup', listener, true)
  void loadSentinel().catch(warnLoadFailed)
  console.warn('[terminal] render-desync sentinel armed (10s post-link bursts + ⇧-capture)')
}

async function captureWhenLoaded(
  listener: (event: MouseEvent) => void,
  paneKey: string,
  terminal: unknown,
  manual: boolean
): Promise<void> {
  try {
    const implementation = sentinel ?? (await loadSentinel())
    if (clickListener !== listener) {
      return
    }
    if (manual) {
      const snapshot = pendingSnapshots.get(paneKey)
      if (snapshot) {
        implementation.persistManualRenderDesync(snapshot)
      }
      return
    }
    forEachLivePaneForDesyncSentinel((key, pane) => {
      if (key === paneKey && pane.terminal === terminal) {
        implementation.startRenderDesyncSampleBurst(terminal)
      }
    })
  } finally {
    if (manual && clickListener === listener) {
      pendingSnapshots.delete(paneKey)
    }
  }
}

function loadSentinel(): Promise<Sentinel> {
  loading ??= loadChunkWithRetry(() => import('./terminal-render-desync-sentinel'), {
    reloadKey: 'terminal-render-desync',
    canRecover: () => false
  })
    .then((module) => {
      sentinel = module
      return module
    })
    .catch((error: unknown) => {
      loading = undefined
      throw error
    })
  return loading
}

function warnLoadFailed(error: unknown): void {
  console.warn('[terminal] render-desync sentinel failed to load', error)
}

export function isTerminalRenderDesyncSentinelArmed(): boolean {
  return sessionArmedOverride ?? readRenderDesyncSentinelFlag()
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
