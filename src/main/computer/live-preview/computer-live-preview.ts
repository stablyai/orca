import type {
  ComputerLivePreviewState,
  ComputerLivePreviewTarget,
  ComputerLivePreviewUnavailableReason
} from '../../../shared/computer/computer-live-preview-types'
import type { ComputerWindowCaptureResult } from '../../../shared/computer/computer-use-runtime-types'
import type {
  ComputerLivePreviewTargets,
  TrackedComputerTarget
} from './computer-live-preview-targets'

type CaptureWindow = (params: {
  pid: number
  windowId: number
  maxEdge: number
}) => Promise<ComputerWindowCaptureResult>

// Previews share the one helper with agents' actions, so at most this many captures wait on it at once.
const MAX_CONCURRENT_CAPTURES = 2

/** Reads a chat's computer-use target and, on request, one fresh frame of exactly that window. */
export class ComputerLivePreviewReader {
  private readonly inflight = new Map<string, Promise<ComputerLivePreviewState>>()

  constructor(
    private readonly targets: ComputerLivePreviewTargets,
    private readonly captureWindow: CaptureWindow,
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  async read(
    sessionId: string,
    options: { frame: boolean; maxEdge: number }
  ): Promise<ComputerLivePreviewState> {
    const target = this.targets.get(sessionId)
    if (!target) {
      return { state: 'idle' }
    }
    if (!options.frame) {
      return { state: 'live', target: this.view(target) }
    }
    if (this.platform !== 'darwin') {
      return { state: 'unavailable', target: this.view(target), reason: 'unsupported' }
    }
    const pending = this.inflight.get(sessionId)
    if (pending) {
      return await pending
    }
    if (this.inflight.size >= MAX_CONCURRENT_CAPTURES) {
      return { state: 'live', target: this.view(target) }
    }
    const capture = this.capture(sessionId, target, options.maxEdge)
    this.inflight.set(sessionId, capture)
    try {
      return await capture
    } finally {
      this.inflight.delete(sessionId)
    }
  }

  private async capture(
    sessionId: string,
    target: TrackedComputerTarget,
    maxEdge: number
  ): Promise<ComputerLivePreviewState> {
    let captured: ComputerWindowCaptureResult
    try {
      captured = await this.captureWindow({
        pid: target.app.pid,
        windowId: target.windowId,
        maxEdge
      })
    } catch (error) {
      return this.unavailable(sessionId, target, unavailableReason(error))
    }
    const current = this.targets.get(sessionId)
    if (!current) {
      return { state: 'idle' }
    }
    // A frame of the window the chat just left would pass as the new target's.
    if (current.revision !== target.revision) {
      return { state: 'live', target: this.view(current) }
    }
    const view = {
      ...this.view(current),
      windowTitle: captured.window.title || current.windowTitle
    }
    const screenshot = captured.screenshot
    if (!screenshot?.data) {
      return {
        state: 'unavailable',
        target: view,
        reason: captured.window.isOffscreen ? 'window_hidden' : 'capture_failed'
      }
    }
    return {
      state: 'live',
      target: view,
      frame: {
        data: screenshot.data,
        format: screenshot.format,
        width: screenshot.width,
        height: screenshot.height
      }
    }
  }

  private unavailable(
    sessionId: string,
    target: TrackedComputerTarget,
    reason: ComputerLivePreviewUnavailableReason
  ): ComputerLivePreviewState {
    const current = this.targets.get(sessionId)
    if (!current) {
      return { state: 'idle' }
    }
    // The failure was the old window's; the new one has not been tried yet.
    if (current.revision !== target.revision) {
      return { state: 'live', target: this.view(current) }
    }
    return { state: 'unavailable', target: this.view(current), reason }
  }

  private view(target: TrackedComputerTarget): ComputerLivePreviewTarget {
    return {
      revision: target.revision,
      appName: target.app.name,
      windowId: target.windowId,
      windowTitle: target.windowTitle,
      ageMs: this.targets.ageOf(target)
    }
  }
}

const UNAVAILABLE_REASON_BY_CODE: Readonly<Record<string, ComputerLivePreviewUnavailableReason>> = {
  window_not_found: 'window_closed',
  app_not_found: 'window_closed',
  permission_denied: 'permission_denied',
  screen_locked: 'screen_locked',
  unsupported_capability: 'unsupported',
  provider_incompatible: 'unsupported'
}

function unavailableReason(error: unknown): ComputerLivePreviewUnavailableReason {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : null
  return (
    (code !== null && Object.hasOwn(UNAVAILABLE_REASON_BY_CODE, code)
      ? UNAVAILABLE_REASON_BY_CODE[code]
      : undefined) ?? 'capture_failed'
  )
}
