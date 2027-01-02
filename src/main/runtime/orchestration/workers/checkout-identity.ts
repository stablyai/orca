import { orchestrationTimestampToMs } from '../../rpc/methods/orchestration/worker/output/worker-output'

export type CheckoutIdentityVerdict = 'exact' | 'replaced' | 'gone' | 'ambiguous'

export class CheckoutIdentityChangedError extends Error {
  readonly code = 'checkout_identity_changed' as const

  constructor() {
    super('checkout_identity_changed')
    this.name = 'CheckoutIdentityChangedError'
  }
}

export type ExpectedCheckoutIdentity = {
  recordedInstanceId?: string | null
  recordedCreatedAt?: string | null
}

const SQLITE_SECOND_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

/**
 * Authoritative execution-host checkout identity check. Prefers durable `worktree_instance_id`;
 * for legacy rows without one, treats timestamps falling inside SQLite's truncated second as
 * ambiguous (never guessing a replacement 250ms later is the original checkout).
 */
export function verifyCheckoutIdentity(args: {
  recordedInstanceId: string | null | undefined
  recordedCreatedAt: string | null | undefined
  workspace: { instanceId?: string | null; createdAt?: number } | null
}): CheckoutIdentityVerdict {
  if (!args.workspace) {
    return 'gone'
  }
  if (args.recordedInstanceId) {
    if (!args.workspace.instanceId) {
      return 'ambiguous'
    }
    return args.workspace.instanceId === args.recordedInstanceId ? 'exact' : 'replaced'
  }
  const createdAt = args.workspace.createdAt
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || !args.recordedCreatedAt) {
    return 'ambiguous'
  }
  const recordedMs = orchestrationTimestampToMs(args.recordedCreatedAt)
  if (recordedMs <= 0) {
    return 'ambiguous'
  }
  if (SQLITE_SECOND_TIMESTAMP_RE.test(args.recordedCreatedAt)) {
    if (createdAt < recordedMs) {
      return 'exact'
    }
    if (createdAt >= recordedMs + 1000) {
      return 'replaced'
    }
    return 'ambiguous'
  }
  return createdAt <= recordedMs ? 'exact' : 'replaced'
}
