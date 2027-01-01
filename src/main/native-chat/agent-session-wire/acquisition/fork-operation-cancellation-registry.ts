import { onHostShutdown } from '../../../host/host-shutdown-state'

const MAX_PENDING_PRE_START_CANCELS = 256

export class ForkOperationCancelledError extends Error {
  constructor(message = 'Fork operation cancelled.') {
    super(message)
    this.name = 'AbortError'
  }
}

export function isForkOperationCancelledError(error: unknown): boolean {
  return (
    error instanceof ForkOperationCancelledError ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

type ActiveForkOperation = {
  callerKey: string
  controller: AbortController
  cleanupParentListener: () => void
}

export type RegisteredForkOperation = {
  signal: AbortSignal
  unregister: () => void
}

/** Tracks in-flight chat fork copies by operation ID so only the owning caller can cancel them. */
export class ForkOperationCancellationRegistry {
  private readonly active = new Map<string, ActiveForkOperation>()
  private readonly cancelledBeforeStart = new Map<string, string>()

  register(input: {
    operationId: string
    callerKey: string
    parentSignal?: AbortSignal
  }): RegisteredForkOperation {
    const { operationId, callerKey, parentSignal } = input
    const controller = new AbortController()
    if (this.cancelledBeforeStart.get(operationId) === callerKey) {
      this.cancelledBeforeStart.delete(operationId)
      controller.abort(new ForkOperationCancelledError())
      return { signal: controller.signal, unregister: () => undefined }
    }
    const previous = this.active.get(operationId)
    if (previous) {
      previous.cleanupParentListener()
      this.active.delete(operationId)
    }
    const onParentAbort = () => {
      controller.abort(parentSignal?.reason ?? new ForkOperationCancelledError())
    }
    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort()
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true })
      }
    }
    const cleanupParentListener = () => {
      parentSignal?.removeEventListener('abort', onParentAbort)
    }
    const entry: ActiveForkOperation = { callerKey, controller, cleanupParentListener }
    this.active.set(operationId, entry)
    return {
      signal: controller.signal,
      unregister: () => {
        if (this.active.get(operationId) === entry) {
          this.active.delete(operationId)
        }
        cleanupParentListener()
      }
    }
  }

  cancel(operationId: string, callerKey: string): boolean {
    const entry = this.active.get(operationId)
    if (entry) {
      if (entry.callerKey !== callerKey) {
        return false
      }
      this.active.delete(operationId)
      entry.cleanupParentListener()
      entry.controller.abort(new ForkOperationCancelledError())
      return true
    }
    this.rememberPreStartCancel(operationId, callerKey)
    return false
  }

  has(operationId: string): boolean {
    return this.active.has(operationId)
  }

  cancelAll(): void {
    const entries = [...this.active.values()]
    this.active.clear()
    this.cancelledBeforeStart.clear()
    for (const entry of entries) {
      entry.cleanupParentListener()
      entry.controller.abort(new ForkOperationCancelledError())
    }
  }

  private rememberPreStartCancel(operationId: string, callerKey: string): void {
    if (this.cancelledBeforeStart.has(operationId)) {
      return
    }
    this.cancelledBeforeStart.set(operationId, callerKey)
    for (const oldest of this.cancelledBeforeStart.keys()) {
      if (this.cancelledBeforeStart.size <= MAX_PENDING_PRE_START_CANCELS) {
        break
      }
      this.cancelledBeforeStart.delete(oldest)
    }
  }
}

export const hostForkCancellationRegistry = new ForkOperationCancellationRegistry()

onHostShutdown(() => hostForkCancellationRegistry.cancelAll())
