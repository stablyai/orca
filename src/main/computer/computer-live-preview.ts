import type {
  ComputerAppInfo,
  ComputerWindowCapture,
  ComputerLivePreviewScope,
  ComputerLivePreviewState,
  ComputerLivePreviewTarget,
  ComputerSnapshotResult
} from '../../shared/computer/computer-use-runtime-types'

type CaptureWindow = (params: {
  pid: number
  windowId: number
  maxEdge: number
  scope: ComputerLivePreviewScope
}) => Promise<ComputerWindowCapture>

type TrackedTarget = {
  app: ComputerAppInfo
  windowId: number
  windowTitle: string
  revision: number
  updatedAt: number
}

type Unavailable = Extract<ComputerLivePreviewState, { state: 'unavailable' }>['reason']

const MAX_TRACKED_CHATS = 64
const FRAME_MAX_EDGE = 960
const UNAVAILABLE_BY_CODE: Readonly<Record<string, Unavailable>> = {
  window_not_found: 'window_closed',
  app_not_found: 'window_closed',
  screen_locked: 'window_hidden',
  permission_denied: 'permission_denied',
  unsupported_capability: 'unsupported'
}

/** Each chat's latest computer-use window on this host, in memory only, and fresh frames of that window or its display. */
export class ComputerLivePreview {
  private readonly targets = new Map<string, TrackedTarget>()
  private lastRevision = 0

  constructor(
    private readonly captureWindow: CaptureWindow,
    private readonly now: () => number = Date.now
  ) {}

  /** Records the window an observe or action result reports for the chat whose agent ran it. */
  note(
    sessionId: string | undefined,
    from: { caller?: { kind: string }; pairedDeviceId?: string },
    { snapshot }: ComputerSnapshotResult
  ): void {
    const windowId = snapshot.window.id
    // A session id names a chat only on its own host, so only this host's CLI may claim one.
    if (
      !sessionId ||
      typeof windowId !== 'number' ||
      from.caller?.kind !== 'local-cli' ||
      from.pairedDeviceId
    ) {
      return
    }
    const previous = this.targets.get(sessionId)
    const sameWindow = previous?.app.pid === snapshot.app.pid && previous.windowId === windowId
    // Re-inserting keeps the map in least-recently-used order for the cap below.
    this.targets.delete(sessionId)
    this.targets.set(sessionId, {
      app: snapshot.app,
      windowId,
      windowTitle: snapshot.window.title,
      revision: sameWindow ? previous.revision : ++this.lastRevision,
      updatedAt: this.now()
    })
    for (const oldest of this.targets.keys()) {
      if (this.targets.size <= MAX_TRACKED_CHATS) {
        break
      }
      this.targets.delete(oldest)
    }
  }

  async read(
    sessionId: string,
    frame: boolean,
    scope: ComputerLivePreviewScope = 'window'
  ): Promise<ComputerLivePreviewState> {
    const target = this.targets.get(sessionId)
    if (!target) {
      return { state: 'idle' }
    }
    if (!frame) {
      return { state: 'live', target: this.view(target) }
    }
    let capture: ComputerWindowCapture | null = null
    let reason: Unavailable = 'capture_failed'
    try {
      capture = await this.captureWindow({
        pid: target.app.pid,
        windowId: target.windowId,
        maxEdge: FRAME_MAX_EDGE,
        scope
      })
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      reason = (Object.hasOwn(UNAVAILABLE_BY_CODE, code) && UNAVAILABLE_BY_CODE[code]) || reason
    }
    const latest = this.targets.get(sessionId)
    if (!latest) {
      return { state: 'idle' }
    }
    // Pixels or a failure of the window the chat just left would pass as the new target's.
    if (latest.revision !== target.revision) {
      return { state: 'live', target: this.view(latest) }
    }
    const view = { ...this.view(latest), windowTitle: capture?.title || latest.windowTitle }
    if (!capture?.screenshot) {
      return {
        state: 'unavailable',
        target: view,
        reason: capture ? (capture.isOffscreen ? 'window_hidden' : 'capture_failed') : reason
      }
    }
    const { data, format, width, height } = capture.screenshot
    return {
      state: 'live',
      target: view,
      frame: {
        src: `data:image/${format};base64,${data}`,
        width,
        height,
        windowFrame: capture.windowFrame
      }
    }
  }

  private view(target: TrackedTarget): ComputerLivePreviewTarget {
    return {
      revision: target.revision,
      appName: target.app.name,
      windowTitle: target.windowTitle,
      ageMs: Math.max(0, this.now() - target.updatedAt)
    }
  }
}
