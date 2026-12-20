import type { Actor, Claim, Id } from './records'

export const CLAIM_HEARTBEAT_MS = 30_000
export const CLAIM_LEASE_MS = 5 * 60_000

export type ClaimRef = Pick<Claim, 'ticketId' | 'leaseId' | 'claimNumber'>

export type ClaimService = {
  /** Null when another machine holds a live claim. */
  claim: (actor: Actor, ticketId: Id, machineId: Id) => Promise<Claim | null>
  /** Throws `claim-lost` once a newer claim number exists. */
  heartbeat: (actor: Actor, ref: ClaimRef) => Promise<Claim>
  /** Heartbeat that also revives a lapsed lease nobody has claimed over. */
  renew: (actor: Actor, ref: ClaimRef) => Promise<Claim>
  /** `swept` marks a claim dropped for having lapsed, so its run may still take it back. */
  release: (actor: Actor, ref: ClaimRef, swept?: boolean) => Promise<void>
  /** Check-before-push. */
  holds: (actor: Actor, ref: ClaimRef) => Promise<boolean>
  get: (actor: Actor, ticketId: Id) => Promise<Claim | null>
  list: (actor: Actor, machineId?: Id) => Promise<Claim[]>
  expired: () => Promise<Claim[]>
}
