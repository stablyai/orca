import {
  setLegacyJournalRetirementHost,
  type LegacyJournalRetirementEvent,
  type LegacyJournalRetirementOffer
} from './journal-legacy-retirement-outcome'

let relay: LegacyJournalRetirementRelay | undefined

export function installLegacyJournalRetirementRelay(): () => void {
  const active = new LegacyJournalRetirementRelay()
  relay = active
  setLegacyJournalRetirementHost({ offer: (offer) => active.offer(offer) })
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

class LegacyJournalRetirementRelay {
  private pending: LegacyJournalRetirementOffer | undefined
  private readonly listeners = new Set<() => void>()

  offer(report: LegacyJournalRetirementOffer): () => void {
    this.pending = report
    for (const listener of this.listeners) {
      listener()
    }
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
    if (this.pending) {
      listener()
    }
    return () => this.listeners.delete(listener)
  }

  async claim(): Promise<LegacyJournalRetirementEvent | null> {
    const report = this.pending
    this.pending = undefined
    // Persist the claim before responding. A lost reply cannot let a second desktop send it.
    return report && (await report.commit()) ? report.event : null
  }
}
