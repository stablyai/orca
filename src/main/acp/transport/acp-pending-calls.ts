import type { AcpPendingResponse, AcpRequestOptions, AcpResponse } from './acp-response-settlement'

const MAX_LATE_RESULT_HANDLERS = 256

/**
 * A peer's outstanding calls by id. An agent kept running across an app restart already saw the
 * earlier app's ids, so this app's start above them and can wait on an earlier app's call.
 */
export class AcpPendingCalls {
  readonly pending = new Map<number, AcpPendingResponse>()
  private readonly lateResults = new Map<number, (result: unknown, hasResult: boolean) => void>()
  private next = 1

  constructor(private readonly closedWith: () => Error | undefined) {}

  /** `onId`: told the id before the request is written. */
  nextId(onId?: (id: number) => void): number {
    const id = this.next++
    onId?.(id)
    return id
  }

  startAbove(floor: number): void {
    this.next = Math.max(this.next, floor + 1)
  }

  /** Waits for the answer to an earlier app's call by its id. */
  adoptEarlier<T>(id: number, method: string, settle: AcpRequestOptions<T>['settle']): Promise<T> {
    const closed = this.closedWith()
    if (closed) {
      return Promise.reject(closed)
    }
    return new Promise<T>((resolve, reject) => {
      const answer = (response: AcpResponse): void => {
        try {
          resolve(settle(response))
        } catch (error) {
          reject(error)
        }
      }
      const call = {
        method,
        resolve: (value: unknown) => answer({ value }),
        reject: (error: Error) => answer({ error })
      }
      this.pending.set(id, call)
    })
  }

  /** Removes a call from pending capacity immediately; optional `onLateReply` handles a late reply. */
  abandon(
    id: number,
    error: Error,
    onLateReply?: (result: unknown, hasResult: boolean) => void
  ): void {
    const pending = this.pending.get(id)
    if (!pending) {
      return
    }
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (onLateReply) {
      if (this.lateResults.size >= MAX_LATE_RESULT_HANDLERS) {
        const oldest = this.lateResults.keys().next().value
        if (oldest !== undefined) {
          this.lateResults.delete(oldest)
        }
      }
      this.lateResults.set(id, onLateReply)
    }
    pending.reject(error)
  }

  consumeLateReply(id: number, result: unknown, hasResult: boolean): void {
    const handler = this.lateResults.get(id)
    if (!handler) {
      return
    }
    this.lateResults.delete(id)
    try {
      handler(result, hasResult)
    } catch {
      /* Late cleanup handlers cannot break peer dispatch. */
    }
  }

  rejectAll(error: Error): void {
    this.lateResults.clear()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
