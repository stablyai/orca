export class RuntimeUploadCancelledError extends Error {
  constructor() {
    super('Upload cancelled')
    this.name = 'RuntimeUploadCancelledError'
  }
}

export function isRuntimeUploadCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === 'RuntimeUploadCancelledError'
}

// Why: a folder's small files upload side by side under one id, so a cancel must reach them all.
const controllers = new Map<string, Set<AbortController>>()
// Why: cancel can also land between two of a drop's files. Remembering the id means the next file aborts instead of the click
// silently doing nothing.
const cancelled = new Set<string>()

/** Ids are renderer-minted, so one window must not reach another window's upload. */
export function scopeRuntimeUploadId(senderId: number, uploadId: string): string {
  return `${senderId}:${uploadId}`
}

/** Registers an upload so it can be cancelled; returns its release callback. */
export function registerCancellableUpload(uploadId: string): {
  signal: AbortSignal
  release: () => void
} {
  const controller = new AbortController()
  if (cancelled.has(uploadId)) {
    controller.abort()
  }
  const active = controllers.get(uploadId) ?? new Set()
  active.add(controller)
  controllers.set(uploadId, active)
  return {
    signal: controller.signal,
    release: () => {
      active.delete(controller)
      if (active.size === 0 && controllers.get(uploadId) === active) {
        controllers.delete(uploadId)
      }
    }
  }
}

export function cancelRuntimeUpload(uploadId: string): void {
  cancelled.add(uploadId)
  for (const controller of controllers.get(uploadId) ?? []) {
    controller.abort()
  }
}

/**
 * Called once a drop is finished so a reused id cannot inherit a stale cancel.
 * A live registration keeps its abort: only its own release may end it.
 */
export function forgetRuntimeUploadCancellation(uploadId: string): void {
  cancelled.delete(uploadId)
}

/** A gone renderer can never release its drops, so its remembered cancels go with it. */
export function forgetRuntimeUploadCancellationsForSender(senderId: number): void {
  const prefix = scopeRuntimeUploadId(senderId, '')
  for (const key of cancelled) {
    if (key.startsWith(prefix)) {
      cancelled.delete(key)
    }
  }
}

export function isUploadCancelled(uploadId: string): boolean {
  return cancelled.has(uploadId)
}
