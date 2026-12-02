import { PromiseSettlementWaiters } from '../../../../shared/concurrency/promise-settlement-waiters'
import { OrchestrationError } from '../../orchestration/orchestration-error'

export type InterruptRequest = {
  signal?: AbortSignal
  revalidateSender?: () => string
}

type Sender = InterruptRequest & { admitted: boolean }

function cancelled(): OrchestrationError {
  return new OrchestrationError('request_aborted', 'The interrupt send was cancelled.')
}

function assertSender(sender: Sender): void {
  if (!sender.admitted && sender.signal?.aborted) {
    throw cancelled()
  }
  sender.revalidateSender?.()
}

export class TerminalInterruptSenders {
  private readonly senders = new Set<Sender>()
  private readonly cancellation = new AbortController()
  private readonly result: PromiseSettlementWaiters<boolean>
  private reserved = false

  get signal(): AbortSignal {
    return this.cancellation.signal
  }

  constructor(stopTurn: (signal: AbortSignal) => Promise<boolean>, onSettled: () => void) {
    this.result = new PromiseSettlementWaiters(stopTurn(this.signal), () => {
      this.cancellation.abort()
      onSettled()
    })
  }

  reserve(): boolean {
    for (const sender of this.senders) {
      try {
        assertSender(sender)
        sender.admitted = true
        this.reserved = true
      } catch {
        // A separate sender can still authorize the same write.
      }
    }
    return this.reserved
  }

  async wait(request: InterruptRequest): Promise<boolean> {
    const sender = { ...request, admitted: this.reserved }
    const cancellation = sender.signal ? new AbortController() : undefined
    const removeSender = () => {
      this.senders.delete(sender)
      if (this.senders.size === 0) {
        this.cancellation.abort()
      }
    }
    const abort = () => {
      removeSender()
      if (!sender.admitted) {
        cancellation?.abort()
      }
    }
    this.senders.add(sender)
    sender.signal?.addEventListener('abort', abort, { once: true })
    try {
      if (sender.signal?.aborted) {
        abort()
      }
      const confirmed = await this.result.wait({
        signal: cancellation?.signal,
        createAbortError: cancelled
      })
      assertSender(sender)
      return confirmed
    } finally {
      sender.signal?.removeEventListener('abort', abort)
      removeSender()
    }
  }
}

export function assertInterruptRequest(request: InterruptRequest): void {
  assertSender({ ...request, admitted: false })
}
