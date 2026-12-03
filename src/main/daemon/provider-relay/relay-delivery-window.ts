import {
  RELAY_ATTACHMENT_ID_MAX_CHARS,
  RELAY_FLOW_INITIAL_CREDIT_BYTES,
  RELAY_FLOW_MAX_IN_FLIGHT_BYTES,
  RELAY_FLOW_RECORD_OVERHEAD_BYTES,
  type ProviderRelayCreditResult
} from '../protocol/daemon-provider-relay-protocol'

export type RelayFlowAttachOptions = {
  attachmentId: string
  initialCreditBytes: number
}

export type RelayCreditGrant = {
  attachmentId: string
  grantId: number
  creditBytes: number
}

/** Credit cost of one atomic relay record: UTF-8 payload bytes plus fixed record overhead. */
export function relayRecordCreditBytes(line: string, utf8Bytes?: number): number {
  return (utf8Bytes ?? Buffer.byteLength(line, 'utf8')) + RELAY_FLOW_RECORD_OVERHEAD_BYTES
}

/** Validates optional flow-control attach fields; returns undefined for legacy attaches. */
export function readRelayFlowAttachOptions(
  attachmentId: unknown,
  initialCreditBytes: unknown,
  supported: boolean
): RelayFlowAttachOptions | undefined {
  if (attachmentId === undefined && initialCreditBytes === undefined) {
    return undefined
  }
  if (!supported) {
    throw new Error('Relay flow control unsupported')
  }
  if (
    typeof attachmentId !== 'string' ||
    attachmentId.length === 0 ||
    attachmentId.length > RELAY_ATTACHMENT_ID_MAX_CHARS
  ) {
    throw new Error('Invalid relay attachment id')
  }
  if (
    initialCreditBytes !== undefined &&
    (typeof initialCreditBytes !== 'number' ||
      !Number.isSafeInteger(initialCreditBytes) ||
      initialCreditBytes < 0)
  ) {
    throw new Error('Invalid relay initial credit')
  }
  return {
    attachmentId,
    initialCreditBytes: Math.min(
      initialCreditBytes ?? RELAY_FLOW_INITIAL_CREDIT_BYTES,
      RELAY_FLOW_MAX_IN_FLIGHT_BYTES
    )
  }
}

export function readRelayCreditGrant(
  attachmentId: unknown,
  grantId: unknown,
  creditBytes: unknown,
  supported = true
): RelayCreditGrant {
  if (!supported) {
    throw new Error('Relay flow control unsupported')
  }
  if (
    typeof attachmentId !== 'string' ||
    attachmentId.length === 0 ||
    attachmentId.length > RELAY_ATTACHMENT_ID_MAX_CHARS ||
    typeof grantId !== 'number' ||
    !Number.isSafeInteger(grantId) ||
    grantId < 1 ||
    typeof creditBytes !== 'number' ||
    !Number.isSafeInteger(creditBytes) ||
    creditBytes < 0
  ) {
    throw new Error('Invalid relay credit')
  }
  return { attachmentId, grantId, creditBytes }
}

export function readRelayAckAttachmentId(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > RELAY_ATTACHMENT_ID_MAX_CHARS
  ) {
    throw new Error('Invalid relay attachment id')
  }
  return value
}

/**
 * Attachment-scoped producer-side byte-credit delivery window.
 * Bounds uncredited bytes sent on this attachment without touching durable ack or spool retention.
 * Credit waits are wake-driven with no polling timers.
 */
export class RelayDeliveryWindow {
  private available: number
  private inFlight = 0
  private lastAppliedGrantId = 0
  private closed = false
  private waiter: { costBytes: number; resolve: (admitted: boolean) => void } | null = null
  private readonly maxAllowanceBytes: number

  constructor(
    readonly attachmentId: string,
    initialCreditBytes: number = RELAY_FLOW_INITIAL_CREDIT_BYTES,
    maxAllowanceBytes: number = RELAY_FLOW_MAX_IN_FLIGHT_BYTES
  ) {
    this.maxAllowanceBytes = maxAllowanceBytes
    this.available = Math.max(0, Math.min(Math.trunc(initialCreditBytes), maxAllowanceBytes))
  }

  get active(): boolean {
    return !this.closed
  }

  get availableBytes(): number {
    return this.available
  }

  get inFlightBytes(): number {
    return this.inFlight
  }

  get lastGrantId(): number {
    return this.lastAppliedGrantId
  }

  /**
   * True when a record of `costBytes` fits in remaining credit, or is larger than the window
   * while no other record is in flight and positive credit is open.
   */
  canAdmit(costBytes: number): boolean {
    if (this.closed || this.available <= 0) {
      return false
    }
    return costBytes <= this.available || this.inFlight === 0
  }

  /** Awaits admission without consuming credit; resolves false immediately if invalidated. */
  waitFor(costBytes: number): Promise<boolean> {
    if (this.closed) {
      return Promise.resolve(false)
    }
    if (this.canAdmit(costBytes)) {
      return Promise.resolve(true)
    }
    return new Promise<boolean>((resolve) => {
      if (this.waiter) {
        this.waiter.resolve(false)
      }
      this.waiter = { costBytes, resolve }
    })
  }

  /** Charges an admitted atomic record; an oversize record consumes all remaining credit once. */
  consume(costBytes: number): boolean {
    if (!this.canAdmit(costBytes)) {
      return false
    }
    const charged = Math.min(costBytes, this.available)
    this.available -= charged
    this.inFlight += charged
    return true
  }

  /** Applies an idempotent bounded grant keyed by monotonically increasing `grantId`. */
  grant(grantId: number, creditBytes: number): ProviderRelayCreditResult {
    if (this.closed) {
      return { applied: false, availableBytes: 0, lastGrantId: this.lastAppliedGrantId }
    }
    if (grantId <= this.lastAppliedGrantId) {
      return {
        applied: false,
        availableBytes: this.available,
        lastGrantId: this.lastAppliedGrantId
      }
    }
    this.lastAppliedGrantId = grantId
    const bounded = Math.min(creditBytes, this.maxAllowanceBytes)
    this.inFlight = Math.max(0, this.inFlight - bounded)
    this.available = Math.min(this.maxAllowanceBytes, this.available + bounded)
    if (this.waiter && this.canAdmit(this.waiter.costBytes)) {
      const waiter = this.waiter
      this.waiter = null
      waiter.resolve(true)
    }
    return {
      applied: true,
      availableBytes: this.available,
      lastGrantId: this.lastAppliedGrantId
    }
  }

  /** Synchronously invalidates this window and settles any pending credit wait with false. */
  invalidate(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.available = 0
    const waiter = this.waiter
    this.waiter = null
    waiter?.resolve(false)
  }
}
