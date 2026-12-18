import * as z from 'zod'
import type { DeviceStoreWriteOp } from './device-store-contract'
import type { DeviceStoreTable } from './device-store-seal'
import { decodeDeviceStoreValue } from './device-store-value-codec'

const MAX_OUTCOME_LENGTH = 5 * 1024

export function isOutcome(table: DeviceStoreTable, key: string) {
  return table === 'draft' && key.startsWith('draft:mcp-outcome:')
}

const tool = z.string().max(512).optional()
const attempt = z.strictObject({ attemptId: z.string().uuid(), tool })
const warning = z.strictObject({
  id: z.string().uuid(),
  attemptId: z.string().uuid().optional(),
  receipt: z.string().uuid().optional(),
  delivered: z.boolean().optional(),
  cleanup: z.boolean().optional(),
  tool
})

const legacy = z.union([attempt, warning.extend({ attempted: tool }), z.string().uuid()])

export function isStoredOutcome(value: string) {
  return value.length <= 8192 && legacy.safeParse(decodeDeviceStoreValue(value, 4096)).success
}

// Only an owner can settle into a missing row. The bridge checks its live claim before recovery.
export function validOutcomeWrite(op: DeviceStoreWriteOp) {
  if (op.value === null) {
    return op.claim !== 'hold' && typeof op.expectedValue === 'string'
  }
  if (op.value.length > MAX_OUTCOME_LENGTH) {
    return false
  }
  const value = decodeDeviceStoreValue(op.value, 4096)
  if (op.claim === 'hold') {
    return op.expectedValue === null && attempt.safeParse(value).success
  }
  const notice = warning.safeParse(value).data
  return (
    (typeof op.expectedValue === 'string' ||
      (op.claim === 'settle' && op.expectedValue === null)) &&
    Boolean(notice?.attemptId || notice?.receipt || notice?.cleanup)
  )
}
