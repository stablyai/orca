import { TerminalAttachCanceledError } from '../protocol/daemon-errors'

export type PendingPtySpawnPreparation = {
  canceled: boolean
  switchAnchor?: { token: string; invocationId: string; at: number; deadline: number }
  // Unlike the polled canceled flag, the signal interrupts in-flight cwd probes on dead shares.
  readonly controller: AbortController
  cancelTimer?: ReturnType<typeof setTimeout>
  // Session IDs can be shared; disconnect cancels only this client's preparations.
  clientId: string
  requestId: string
}

export class DaemonPtySpawnPreparations {
  private readonly pending = new Map<string, Set<PendingPtySpawnPreparation>>()
  private readonly cancellationByPreparation = new WeakMap<
    PendingPtySpawnPreparation,
    { promise: Promise<void>; resolve: () => void }
  >()

  constructor(private readonly preparePtySpawn: () => Promise<void>) {}

  register(
    sessionId: string,
    clientId: string,
    requestId: string,
    cancelAfterMs: unknown
  ): PendingPtySpawnPreparation {
    const preparation: PendingPtySpawnPreparation = {
      canceled: false,
      controller: new AbortController(),
      clientId,
      requestId
    }
    let resolveCancellation!: () => void
    const cancellation = new Promise<void>((resolve) => {
      resolveCancellation = resolve
    })
    this.cancellationByPreparation.set(preparation, {
      promise: cancellation,
      resolve: resolveCancellation
    })
    if (Number.isSafeInteger(cancelAfterMs) && Number(cancelAfterMs) > 0) {
      preparation.cancelTimer = setTimeout(
        () => this.cancelPreparation(preparation),
        Math.min(Number(cancelAfterMs), 300_000)
      )
      preparation.cancelTimer.unref()
    }
    const pendingForSession = this.pending.get(sessionId) ?? new Set()
    pendingForSession.add(preparation)
    this.pending.set(sessionId, pendingForSession)
    return preparation
  }

  prepareSwitch(sessionId: string, clientId: string, requestId: string, invocationId: string) {
    const preparation = this.register(sessionId, clientId, requestId, undefined)
    preparation.switchAnchor = {
      token: requestId,
      invocationId,
      at: performance.now(),
      deadline: Infinity
    }
    preparation.cancelTimer = setTimeout(() => {
      this.cancelPreparation(preparation)
      this.finish(sessionId, preparation)
    }, 720_000)
    preparation.cancelTimer.unref?.()
    return { anchor: requestId }
  }

  commitSwitch(
    sessionId: string,
    clientId: string,
    requestId: string,
    execution: { invocationId: string; anchor?: string; remainingMs?: number }
  ): PendingPtySpawnPreparation {
    const preparation = [...(this.pending.get(sessionId) ?? [])].find(
      (entry) =>
        entry.clientId === clientId &&
        entry.switchAnchor?.token === execution.anchor &&
        entry.switchAnchor?.invocationId === execution.invocationId
    )
    const anchor = preparation?.switchAnchor
    if (
      !preparation ||
      !anchor ||
      preparation.canceled ||
      !Number.isFinite(execution.remainingMs) ||
      execution.remainingMs! <= 0 ||
      execution.remainingMs! > 720_000 ||
      anchor.deadline !== Infinity
    ) {
      throw new TerminalAttachCanceledError(sessionId)
    }
    anchor.deadline = anchor.at + execution.remainingMs!
    preparation.requestId = requestId
    if (performance.now() >= anchor.deadline) {
      this.cancelPreparation(preparation)
      this.finish(sessionId, preparation)
      throw new TerminalAttachCanceledError(sessionId)
    }
    if (preparation.cancelTimer) {
      clearTimeout(preparation.cancelTimer)
    }
    preparation.cancelTimer = setTimeout(
      () => this.cancelPreparation(preparation),
      anchor.deadline - performance.now()
    )
    preparation.cancelTimer.unref?.()
    return preparation
  }

  isCanceled(preparation: PendingPtySpawnPreparation): boolean {
    return (
      preparation.canceled ||
      (preparation.switchAnchor !== undefined &&
        performance.now() >= preparation.switchAnchor.deadline)
    )
  }

  async awaitUnlessCanceled<T>(
    sessionId: string,
    preparation: PendingPtySpawnPreparation,
    task: Promise<T>
  ): Promise<T> {
    if (this.isCanceled(preparation)) {
      throw new TerminalAttachCanceledError(sessionId)
    }
    // Return protocol cancellation before shutdown tears down the client transport.
    const cancellation = this.cancellationByPreparation.get(preparation)
    if (!cancellation) {
      const value = await task
      if (this.isCanceled(preparation)) {
        throw new TerminalAttachCanceledError(sessionId)
      }
      return value
    }
    const taskOutcome = task.then(
      (value) => ({ status: 'resolved' as const, value }),
      (error: unknown) => ({ status: 'rejected' as const, error })
    )
    const outcome = await Promise.race([
      taskOutcome,
      cancellation.promise.then(() => ({ status: 'canceled' as const }))
    ])
    if (outcome.status === 'canceled' || this.isCanceled(preparation)) {
      throw new TerminalAttachCanceledError(sessionId)
    }
    if (outcome.status === 'rejected') {
      throw outcome.error
    }
    return outcome.value
  }

  async prepareUnlessCanceled(
    sessionId: string,
    preparation: PendingPtySpawnPreparation
  ): Promise<void> {
    await this.awaitUnlessCanceled(sessionId, preparation, this.preparePtySpawn())
  }

  finish(sessionId: string, preparation: PendingPtySpawnPreparation): void {
    if (preparation.cancelTimer) {
      clearTimeout(preparation.cancelTimer)
    }
    this.cancellationByPreparation.delete(preparation)
    const pendingForSession = this.pending.get(sessionId)
    pendingForSession?.delete(preparation)
    if (pendingForSession?.size === 0) {
      this.pending.delete(sessionId)
    }
  }

  cancel(sessionId: string, request?: { clientId: string; requestId?: string }): boolean {
    const pendingForSession = this.pending.get(sessionId)
    if (!pendingForSession) {
      return false
    }
    let canceled = false
    for (const preparation of pendingForSession) {
      if (
        request &&
        (preparation.clientId !== request.clientId ||
          (request.requestId !== undefined && preparation.requestId !== request.requestId))
      ) {
        continue
      }
      this.cancelPreparation(preparation)
      canceled = true
    }
    return canceled
  }

  cancelForClient(clientId: string): void {
    for (const pendingForSession of this.pending.values()) {
      for (const preparation of pendingForSession) {
        if (preparation.clientId === clientId) {
          this.cancelPreparation(preparation)
        }
      }
    }
  }
  private cancelPreparation(preparation: PendingPtySpawnPreparation): void {
    preparation.canceled = true
    preparation.controller.abort()
    this.cancellationByPreparation.get(preparation)?.resolve()
  }

  cancelAll(): void {
    for (const sessionId of this.pending.keys()) {
      this.cancel(sessionId)
    }
  }
}
