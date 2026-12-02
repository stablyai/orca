import { randomUUID } from 'node:crypto'
import {
  setLegacyJournalRetirementHost,
  type LegacyJournalRetirementEvent,
  type LegacyJournalRetirementOffer
} from './journal-legacy-retirement-outcome'

let relay: LegacyJournalRetirementRelay | undefined

export function installLegacyJournalRetirementRelay(): () => void {
  const active = new LegacyJournalRetirementRelay()
  relay = active
  setLegacyJournalRetirementHost({
    offer: (offer) => active.offer(offer),
    refreshOffer: () => active.refresh()
  })
  return () => {
    if (relay === active) {
      relay = undefined
      setLegacyJournalRetirementHost(undefined)
    }
  }
}

export function getLegacyJournalRetirementRelay(): LegacyJournalRetirementRelay | undefined {
  return relay
}

type Claim = {
  owner: string
  receipt: string
  report: LegacyJournalRetirementOffer
  accepted: boolean
  writing?: Promise<void>
}

class LegacyJournalRetirementRelay {
  private pending: LegacyJournalRetirementOffer | undefined
  private claimed: Claim | undefined
  private retryPending = false
  private readonly listeners = new Set<() => void>()

  offer(report: LegacyJournalRetirementOffer): () => void {
    this.pending = report
    if (
      this.claimed &&
      !this.claimed.accepted &&
      this.claimed.report.signature !== report.signature
    ) {
      this.claimed = undefined
    }
    this.publish()
    return () => {
      if (this.pending === report) {
        this.pending = undefined
      }
    }
  }

  subscribe(notify: () => void): () => void {
    const listener = (): void => {
      try {
        notify()
      } catch {
        // A closing stream must not interrupt maintenance or another desktop's notification.
      }
    }
    this.listeners.add(listener)
    if (this.pending || (this.claimed && !this.claimed.accepted)) {
      listener()
    }
    return () => this.listeners.delete(listener)
  }

  claim(owner: string): { receipt: string; event: LegacyJournalRetirementEvent } | null {
    if (!this.claimed && this.pending) {
      this.claimed = { owner, receipt: randomUUID(), report: this.pending, accepted: false }
    }
    const claim = this.claimed
    return claim?.owner === owner && !claim.accepted
      ? { receipt: claim.receipt, event: claim.report.event }
      : null
  }

  settle(
    owner: string,
    { receipt, accepted }: { receipt: string; accepted: boolean }
  ): Promise<void> | void {
    const claim = this.claimed
    if (claim?.owner !== owner || claim.receipt !== receipt || claim.accepted) {
      return
    }
    if (accepted) {
      claim.accepted = true
      if (this.pending?.signature === claim.report.signature) {
        this.pending = undefined
      }
      return this.save(claim)
    }
    this.claimed = undefined
    // Retry a refusal on maintenance or reconnect, so a busy client cannot cause a send loop.
    if (this.pending?.signature === claim.report.signature) {
      this.retryPending = true
    } else {
      this.publish()
    }
  }

  refresh(): void {
    if (this.claimed?.accepted) {
      this.save(this.claimed)
    } else if (this.retryPending) {
      this.publish()
    }
  }

  private publish(): void {
    this.retryPending = false
    if (!this.claimed?.accepted && (this.pending || this.claimed)) {
      this.listeners.forEach((listener) => listener())
    }
  }

  private save(claim: Claim): Promise<void> {
    return (claim.writing ??= claim.report.commit().then((written) => {
      claim.writing = undefined
      if (written) {
        this.claimed = undefined
        this.publish()
      }
    }))
  }
}
