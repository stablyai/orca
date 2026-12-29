import { randomUUID } from 'node:crypto'
import { resolveTelemetryDisableEnv } from '../../../telemetry/consent'
import {
  setLegacyJournalRetirementHost,
  type LegacyJournalRetirementEvent,
  type LegacyJournalRetirementOffer
} from './journal-legacy-retirement-outcome'

const CLAIM_LEASE_MS = 10 * 60_000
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
  expiresAt: number
  report: LegacyJournalRetirementOffer
  accepted: boolean
  writing?: Promise<void>
}

class LegacyJournalRetirementRelay {
  private pending: LegacyJournalRetirementOffer | undefined
  private claimed: Claim | undefined
  private retryPending = false
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly unavailable = new Map<string, number>()
  private nextAdmission = Infinity

  offer(report: LegacyJournalRetirementOffer): () => void {
    const changed = this.pending?.signature !== report.signature
    this.pending = report
    if (changed && !this.claimed) {
      this.publish()
    }
    return () => {
      if (this.pending === report) {
        this.pending = undefined
      }
    }
  }

  subscribe(device: string, notify: () => void): () => void {
    const listener = (): void => {
      try {
        notify()
      } catch {
        // A closing stream must not interrupt maintenance or another desktop's notification.
      }
    }
    const listeners = this.listeners.get(device) ?? new Set()
    this.listeners.set(device, listeners)
    listeners.add(listener)
    // A replacement stream can attach before the old stream's cleanup releases backoff.
    if (
      !resolveTelemetryDisableEnv() &&
      (this.pending || (this.claimed && !this.claimed.accepted))
    ) {
      listener()
    }
    return () => {
      if (listeners.delete(listener) && listeners.size === 0) {
        this.listeners.delete(device)
        this.unavailable.delete(device)
      }
    }
  }

  backOff(device: string, delay: true | number = true): void {
    if (this.listeners.has(device)) {
      const until = delay === true ? Infinity : performance.now() + delay
      this.unavailable.set(device, until)
      this.nextAdmission = Math.min(this.nextAdmission, until)
    }
  }

  claim(
    device: string,
    owner: string
  ): { receipt: string; event: LegacyJournalRetirementEvent; hostAppVersion: string } | null {
    if (resolveTelemetryDisableEnv()) {
      return null
    }
    this.unavailable.delete(device)
    this.expireClaim()
    if (!this.claimed && this.pending) {
      this.claimed = {
        owner,
        receipt: randomUUID(),
        expiresAt: performance.now() + CLAIM_LEASE_MS,
        report: this.pending,
        accepted: false
      }
    }
    const claim = this.claimed
    return claim?.owner === owner && !claim.accepted
      ? {
          receipt: claim.receipt,
          event: claim.report.event,
          hostAppVersion: claim.report.hostAppVersion
        }
      : null
  }

  settle(
    owner: string,
    { receipt, accepted }: { receipt: string; accepted: boolean },
    unavailableDevice?: string
  ): Promise<void> | void {
    this.refreshClaimLease()
    const claim = this.claimed
    if (claim?.owner !== owner || claim.receipt !== receipt || claim.accepted) {
      return
    }
    if (resolveTelemetryDisableEnv()) {
      this.claimed = undefined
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
    if (unavailableDevice !== undefined) {
      this.backOff(unavailableDevice)
    }
    // Retry a refusal on maintenance or reconnect, so a busy client cannot cause a send loop.
    if (this.pending?.signature === claim.report.signature) {
      this.retryPending = true
    } else {
      this.publish()
    }
  }

  refresh(): void {
    this.refreshClaimLease()
    if (this.claimed?.accepted) {
      void this.save(this.claimed)
    } else if (this.retryPending) {
      this.publish()
    }
  }

  refreshClaimLease(): void {
    const now = this.nextAdmission === Infinity ? 0 : performance.now()
    let reopened = false
    if (now >= this.nextAdmission) {
      this.nextAdmission = Infinity
      for (const [device, until] of this.unavailable) {
        if (now >= until) {
          this.unavailable.delete(device)
          reopened = true
        } else {
          this.nextAdmission = Math.min(this.nextAdmission, until)
        }
      }
    }
    if (this.expireClaim() || reopened) {
      this.publish()
    }
  }

  private expireClaim(): boolean {
    const claim = this.claimed
    if (!claim || claim.accepted || claim.expiresAt > performance.now()) {
      return false
    }
    this.claimed = undefined
    return true
  }

  private publish(): void {
    this.retryPending = false
    if (
      !resolveTelemetryDisableEnv() &&
      !this.claimed?.accepted &&
      (this.pending || this.claimed)
    ) {
      for (const [device, listeners] of this.listeners) {
        if (!this.unavailable.has(device)) {
          listeners.forEach((listener) => listener())
        }
      }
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
