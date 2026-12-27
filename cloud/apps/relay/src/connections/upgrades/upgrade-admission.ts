import {
  hasAdmissionCapacity,
  RELAY_ADMISSION_BUDGETS
} from '@orca-cloud/relay-contract/admission-budgets'
import type WebSocket from 'ws'
import type { RelayConnectionLedger, RelayConnectionUpgrade } from '../relay-connection-ledger.js'

const MAX_TRACKED_SOURCES = 4_096

// Counts phone and host-data upgrades that have not authenticated yet, and every open socket when there is no ledger.
export class UpgradeAdmission {
  private preAuth = 0
  private unledgered = 0
  private readonly preAuthBySource = new Map<string, number>()
  private readonly attemptsBySource = new Map<string, { windowStartedAt: number; count: number }>()

  constructor(
    private readonly ledger: RelayConnectionLedger | null,
    private readonly totalRequestCeiling: number | undefined
  ) {}

  get preAuthConnections(): number {
    return this.preAuth
  }

  get totalConnections(): number {
    return this.ledger?.counts().physicalConnections ?? this.unledgered
  }

  admit(source: string): boolean {
    const now = Date.now()
    const currentWindow = this.attemptsBySource.get(source)
    const attempts =
      !currentWindow || now - currentWindow.windowStartedAt >= 60_000
        ? { windowStartedAt: now, count: 0 }
        : currentWindow
    const sourceCount = this.preAuthBySource.get(source) ?? 0
    if (
      !hasAdmissionCapacity({
        totalRequests: this.totalConnections,
        preAuthConnections: this.preAuth,
        sourcePreAuthConnections: sourceCount,
        totalRequestCeiling: this.totalRequestCeiling
      }) ||
      attempts.count >= RELAY_ADMISSION_BUDGETS.maxPreAuthAttemptsPerSourcePerMinute
    ) {
      return false
    }
    attempts.count++
    this.attemptsBySource.delete(source)
    this.attemptsBySource.set(source, attempts)
    // A bounded LRU keeps source churn from becoming its own memory attack.
    if (this.attemptsBySource.size > MAX_TRACKED_SOURCES) {
      this.attemptsBySource.delete(this.attemptsBySource.keys().next().value!)
    }
    this.preAuth++
    this.preAuthBySource.set(source, sourceCount + 1)
    return true
  }

  // An admitted upgrade authenticated, failed or went away: it no longer counts as pre-auth.
  settle(source: string): void {
    this.preAuth = Math.max(0, this.preAuth - 1)
    const next = (this.preAuthBySource.get(source) ?? 1) - 1
    if (next <= 0) {
      this.preAuthBySource.delete(source)
    } else {
      this.preAuthBySource.set(source, next)
    }
  }

  track(socket: WebSocket, upgrade: RelayConnectionUpgrade | null): void {
    if (upgrade) {
      upgrade.promote(socket)
      return
    }
    this.unledgered++
    socket.once('close', () => {
      this.unledgered = Math.max(0, this.unledgered - 1)
    })
  }
}
