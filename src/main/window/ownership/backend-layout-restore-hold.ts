export const BACKEND_RESTART_LAYOUT_HOLD_TIMEOUT_MS = 15_000

type LayoutRestoreWaiter = {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

type LayoutRestoreHold = {
  incarnation: string | undefined
  readonly waiters: Set<LayoutRestoreWaiter>
  timer: ReturnType<typeof setTimeout> | null
}

export type BackendLayoutRestoreHold = {
  isActive(): boolean
  arm(incarnation: string | undefined): void
  bind(incarnation: string | undefined): void
  releaseFor(targetIncarnation: string | undefined): void
  failFor(targetIncarnation: string | undefined, reason: string): void
  failAll(reason: string): void
  wait(signal?: AbortSignal): Promise<void> | undefined
}

/** Holds window layout.subscribe requests across a backend restart until restored claims are installed. */
export function createBackendLayoutRestoreHold(timeoutMs: number): BackendLayoutRestoreHold {
  let hold: LayoutRestoreHold | null = null

  const startTimer = (active: LayoutRestoreHold): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(() => {
      if (hold === active) {
        settle(false, 'Timed out waiting for backend layout restore.')
      }
    }, timeoutMs)
    timer.unref?.()
    return timer
  }

  const settle = (ok: boolean, reason?: string): void => {
    const active = hold
    if (!active) {
      return
    }
    hold = null
    if (active.timer !== null) {
      clearTimeout(active.timer)
    }
    const waiters = Array.from(active.waiters)
    active.waiters.clear()
    const error = ok ? undefined : new Error(reason ?? 'Backend layout restore cancelled.')
    for (const waiter of waiters) {
      waiter.cleanup()
      if (error) {
        waiter.reject(error)
      } else {
        waiter.resolve()
      }
    }
  }

  const arm = (incarnation: string | undefined): void => {
    settle(false, 'Backend disconnected before layout restore completed.')
    const active: LayoutRestoreHold = { incarnation, waiters: new Set(), timer: null }
    active.timer = startTimer(active)
    hold = active
  }

  return {
    isActive: () => hold !== null,
    arm,
    bind(incarnation: string | undefined): void {
      if (hold && hold.incarnation === undefined) {
        hold.incarnation = incarnation
        if (hold.timer !== null) {
          clearTimeout(hold.timer)
        }
        hold.timer = startTimer(hold)
        return
      }
      arm(incarnation)
    },
    releaseFor(targetIncarnation: string | undefined): void {
      if (hold && hold.incarnation === targetIncarnation) {
        settle(true)
      }
    },
    failFor(targetIncarnation: string | undefined, reason: string): void {
      if (hold && hold.incarnation === targetIncarnation) {
        settle(false, reason)
      }
    },
    failAll(reason: string): void {
      settle(false, reason)
    },
    wait(signal?: AbortSignal): Promise<void> | undefined {
      const active = hold
      if (!active) {
        return undefined
      }
      if (signal?.aborted) {
        return Promise.reject(new Error('Layout restore wait aborted.'))
      }
      return new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          active.waiters.delete(waiter)
          reject(new Error('Layout restore wait aborted.'))
        }
        const waiter: LayoutRestoreWaiter = {
          resolve,
          reject,
          cleanup: () => signal?.removeEventListener('abort', onAbort)
        }
        active.waiters.add(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}
