import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'

export type PureClientOverlayUnloadEntry = {
  readonly environmentId: string
  readonly patch: PureClientDesktopOverlayPatch
}

type PureClientOverlayHandlers = {
  readonly flush: () => Promise<boolean>
  readonly takeUnloadPatch?: () => {
    readonly patch: PureClientDesktopOverlayPatch
    readonly rollback: () => void
  } | null
}

const handlersByEnvironmentId = new Map<string, PureClientOverlayHandlers>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** Register per-environment flush and synchronous unload-patch handlers. */
export function registerPureClientOverlayHandlers(
  environmentId: string,
  handlers: PureClientOverlayHandlers
): () => void {
  handlersByEnvironmentId.set(environmentId, handlers)
  return () => {
    if (handlersByEnvironmentId.get(environmentId) === handlers) {
      handlersByEnvironmentId.delete(environmentId)
    }
  }
}

/** Sends one paired server's unsent overlay changes now. */
export async function flushPureClientDesktopOverlay(environmentId: string): Promise<boolean> {
  return (await handlersByEnvironmentId.get(environmentId)?.flush()) ?? true
}

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along.
 *  False when one did not arrive; the next flush sends it again. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  const arrived = await Promise.all(
    [...handlersByEnvironmentId.values()].map((handlers) => handlers.flush())
  )
  return !arrived.includes(false)
}

/** Synchronously extracts unsent overlay patches for beforeunload staging, with rollback on failure. */
export function collectPureClientOverlayUnloadPatches(): {
  readonly entries: PureClientOverlayUnloadEntry[]
  readonly rollback: () => void
} {
  const entries: PureClientOverlayUnloadEntry[] = []
  const rollbacks: (() => void)[] = []
  for (const [environmentId, handlers] of handlersByEnvironmentId) {
    const taken = handlers.takeUnloadPatch?.()
    if (taken) {
      entries.push({ environmentId, patch: taken.patch })
      rollbacks.push(taken.rollback)
    }
  }
  return {
    entries,
    rollback: () => {
      for (const rollback of rollbacks) {
        rollback()
      }
    }
  }
}

/** Texts typed soon after such a flush must not wait either. */
export function sendsPureClientOverlaysAtOnce(): boolean {
  return performance.now() < sendAtOnceUntil
}
