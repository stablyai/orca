// Calls that ended on this host without a run. The cloud holds room for a call until it hears so.
import type { LedgerCall, WebhookHostLedger } from './webhook-host-ledger'

/** Tells the cloud how the call of this delivery ended; `told` once it knows. */
export type WebhookEndReporter = (
  deliveryId: string,
  end: NonNullable<LedgerCall['over']>,
  told: () => void
) => void

export class WebhookCallEnds {
  private reporter: WebhookEndReporter | null = null

  constructor(private readonly ledger: WebhookHostLedger) {
    ledger.onOver = (call) => this.report(call)
  }

  /** A connection said hello: it reports from now on, first what none confirmed (a restart, an outage). */
  reportTo(reporter: WebhookEndReporter): void {
    this.reporter = reporter
    this.reportAll()
  }

  /** Says every end none confirmed again. */
  reportAll(): void {
    this.ledger.calls().forEach((call) => this.report(call))
  }

  private report({ callId, deliveryId, over }: LedgerCall): void {
    if (deliveryId && over) {
      this.reporter?.(deliveryId, over, () => this.ledger.told(callId))
    }
  }
}
