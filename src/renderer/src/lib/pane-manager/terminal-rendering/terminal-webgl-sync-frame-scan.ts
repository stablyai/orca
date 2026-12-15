import type { ManagedPaneInternal } from '../pane-manager-types'
import { queuedByTerminal } from '../terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWebglBackingReleased } from './terminal-webgl-hidden-canvas-release'

export type SyncFramePredicate = (pane: ManagedPaneInternal) => boolean

function hasPendingXtermWriteBuffer(terminal: object): boolean {
  const core = '_core' in terminal ? terminal._core : null
  if (!core || typeof core !== 'object' || !('_writeBuffer' in core)) {
    return false
  }
  const wb = core._writeBuffer
  if (!wb || typeof wb !== 'object' || !('_writeBuffer' in wb) || !Array.isArray(wb._writeBuffer)) {
    return false
  }
  const offset =
    '_bufferOffset' in wb && typeof wb._bufferOffset === 'number' && wb._bufferOffset > 0
      ? wb._bufferOffset
      : 0
  return offset < wb._writeBuffer.length
}

/** O(1) check: true when a live (uncollapsed) WebGL pane is latched in DEC-2026 sync or still has unparsed buffered output. */
export function isPaneHoldingSynchronizedFrame(pane: ManagedPaneInternal): boolean {
  if (!pane.webglAddon || isTerminalWebglBackingReleased(pane.terminal)) {
    return false
  }
  if (pane.terminal?.modes?.synchronizedOutputMode) {
    return true
  }
  const queued = queuedByTerminal.get(pane.terminal)
  if (queued && queued.chunkIndex < queued.chunks.length) {
    return true
  }
  return hasPendingXtermWriteBuffer(pane.terminal)
}

/** Memoize per-pane DEC-2026 checks across one suspension transaction. */
export function createSyncFramePredicate(): SyncFramePredicate {
  const cache = new Map<ManagedPaneInternal, boolean>()
  return (pane) => {
    const cached = cache.get(pane)
    if (cached !== undefined) {
      return cached
    }
    const result = isPaneHoldingSynchronizedFrame(pane)
    cache.set(pane, result)
    return result
  }
}
