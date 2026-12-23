import type { ManagedPaneInternal } from '../pane-manager-types'
import { queuedByTerminal } from '../terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWebglBackingReleased } from './terminal-webgl-hidden-canvas-release'

export const frameEvictionOrder = ['idle', 'pending', 'synchronized'] as const
type FrameState = (typeof frameEvictionOrder)[number]
export type GetFrameState = (pane: ManagedPaneInternal) => FrameState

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

function getFrameState(pane: ManagedPaneInternal): FrameState {
  if (!pane.webglAddon || isTerminalWebglBackingReleased(pane.terminal)) {
    return 'idle'
  }
  if (pane.terminal.modes?.synchronizedOutputMode) {
    return 'synchronized'
  }
  const queued = queuedByTerminal.get(pane.terminal)
  return (queued && queued.chunkIndex < queued.chunks.length) ||
    hasPendingXtermWriteBuffer(pane.terminal)
    ? 'pending'
    : 'idle'
}

// Unparsed output may open a frame, so it vetoes collapse but ranks below a confirmed DEC hold.
export function isPaneHoldingSynchronizedFrame(pane: ManagedPaneInternal): boolean {
  return getFrameState(pane) !== 'idle'
}

export function createFrameStateReader(): GetFrameState {
  const cache = new Map<ManagedPaneInternal, FrameState>()
  return (pane) => {
    const cached = cache.get(pane)
    if (cached !== undefined) {
      return cached
    }
    const result = getFrameState(pane)
    cache.set(pane, result)
    return result
  }
}
