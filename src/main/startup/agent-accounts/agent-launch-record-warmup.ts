import type { BrowserWindow, WebContents } from 'electron'
import { mainProcessState as state } from '../main-process-state'
import { isHostShuttingDown, onHostShutdown } from '../../host/host-shutdown-state'

// Defer synchronous disk work (95-280ms measured under load) past first-load renderer startup.
export const AGENT_LAUNCH_RECORD_WARMUP_DELAY_MS = 1_500

let warmupTimer: ReturnType<typeof setTimeout> | null = null
let pendingLoadListener: { webContents: WebContents; listener: () => void } | null = null
let unsubscribeShutdown: (() => void) | null = null

export function cancelAgentLaunchRecordWarmup(): void {
  if (warmupTimer) {
    clearTimeout(warmupTimer)
    warmupTimer = null
  }
  if (pendingLoadListener) {
    const { webContents, listener } = pendingLoadListener
    pendingLoadListener = null
    if (!webContents.isDestroyed()) {
      webContents.off('did-finish-load', listener)
    }
  }
  unsubscribeShutdown?.()
  unsubscribeShutdown = null
}

/** Warm once startup settles and a launch-capable client connects, avoiding first-launch disk cost. */
function markStartupSettled(): void {
  warmupTimer = null
  unsubscribeShutdown?.()
  unsubscribeShutdown = null
  if (isHostShuttingDown()) {
    return
  }
  state.core.runtime?.parts.host.noteAgentLaunchStartupSettled()
}

function warmLater(): void {
  pendingLoadListener = null
  if (isHostShuttingDown()) {
    cancelAgentLaunchRecordWarmup()
    return
  }
  if (warmupTimer) {
    clearTimeout(warmupTimer)
  }
  warmupTimer = setTimeout(markStartupSettled, AGENT_LAUNCH_RECORD_WARMUP_DELAY_MS)
  warmupTimer.unref?.()
}

/** Defer until after first load to protect startup and first paint. */
export function scheduleAgentLaunchRecordWarmup(window: BrowserWindow | null): void {
  cancelAgentLaunchRecordWarmup()
  if (isHostShuttingDown()) {
    return
  }
  unsubscribeShutdown = onHostShutdown(cancelAgentLaunchRecordWarmup)
  if (!window || window.isDestroyed() || !window.webContents.isLoading()) {
    warmLater()
    return
  }
  pendingLoadListener = { webContents: window.webContents, listener: warmLater }
  window.webContents.once('did-finish-load', warmLater)
}
