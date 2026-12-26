// Hands the host's call outcomes to local webhooks, so a call the host settled stops waiting there.
import type { WebhookCloudCalls } from '../webhook-cloud-routes'
import type { WebhookHostLedger } from '../webhook-host-ledger'
import type { LocalSettledOutcome } from './local-webhook-records'

const RETRY_MS = 60_000

/**
 * Sends each outcome once; when a send fails, every outcome the ledger keeps is sent again later, as
 * at start and on a switch. The ledger is the record, so a lost write or a restart loses none.
 */
export class LocalWebhookSettlement {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly host: () => {
      routes: Pick<WebhookCloudCalls, 'settled'>
      ledger: Pick<WebhookHostLedger, 'calls'>
    },
    private readonly retryMs = RETRY_MS
  ) {}

  settle(callId: string, outcome: LocalSettledOutcome): void {
    void this.send(callId, outcome)
  }

  /** Sends every outcome the ledger keeps; a call it changes nothing for costs no write. */
  async reconcile(): Promise<void> {
    for (const call of this.host().ledger.calls()) {
      if (!(await this.send(call.callId, call))) {
        return
      }
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async send(callId: string, outcome: LocalSettledOutcome): Promise<boolean> {
    try {
      await this.host().routes.settled?.(callId, outcome)
      return true
    } catch {
      this.timer ??= setTimeout(() => {
        this.timer = null
        void this.reconcile()
      }, this.retryMs)
      this.timer.unref?.()
      return false
    }
  }
}
