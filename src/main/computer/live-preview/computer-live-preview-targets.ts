import type { ComputerAppInfo } from '../../../shared/computer/computer-use-runtime-types'

export type TrackedComputerTarget = {
  app: ComputerAppInfo
  windowId: number
  windowTitle: string
  revision: number
  updatedAt: number
}

const MAX_TRACKED_SESSIONS = 64
const TARGET_TTL_MS = 30 * 60_000

/** Each chat's latest computer-use window on this host, in memory only; never pixels. */
export class ComputerLivePreviewTargets {
  private readonly targets = new Map<string, TrackedComputerTarget>()
  private lastRevision = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** Records the window an observe or action result reports; results without one change nothing. */
  note(sessionId: string, result: unknown): void {
    const observed = observedWindow(result)
    if (!observed) {
      return
    }
    const previous = this.get(sessionId)
    const sameWindow =
      previous !== null &&
      previous.app.pid === observed.app.pid &&
      previous.windowId === observed.windowId
    // Re-inserting keeps the map in least-recently-used order for the cap below.
    this.targets.delete(sessionId)
    this.targets.set(sessionId, {
      ...observed,
      revision: sameWindow ? previous.revision : ++this.lastRevision,
      updatedAt: this.now()
    })
    for (const oldest of this.targets.keys()) {
      if (this.targets.size <= MAX_TRACKED_SESSIONS) {
        break
      }
      this.targets.delete(oldest)
    }
  }

  get(sessionId: string): TrackedComputerTarget | null {
    const target = this.targets.get(sessionId)
    if (!target) {
      return null
    }
    if (this.now() - target.updatedAt > TARGET_TTL_MS) {
      this.targets.delete(sessionId)
      return null
    }
    return target
  }

  ageOf(target: TrackedComputerTarget): number {
    return Math.max(0, this.now() - target.updatedAt)
  }
}

function observedWindow(
  result: unknown
): Pick<TrackedComputerTarget, 'app' | 'windowId' | 'windowTitle'> | null {
  if (!isRecord(result) || !isRecord(result.snapshot)) {
    return null
  }
  const { app, window } = result.snapshot
  if (!isRecord(app) || !isRecord(window)) {
    return null
  }
  if (
    typeof app.name !== 'string' ||
    typeof app.pid !== 'number' ||
    typeof window.id !== 'number' ||
    !Number.isInteger(window.id) ||
    window.id < 0
  ) {
    return null
  }
  return {
    app: {
      name: app.name,
      bundleId: typeof app.bundleId === 'string' ? app.bundleId : null,
      pid: app.pid
    },
    windowId: window.id,
    windowTitle: typeof window.title === 'string' ? window.title : ''
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export const computerLivePreviewTargets = new ComputerLivePreviewTargets()
