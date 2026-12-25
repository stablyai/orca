import { isPlainRecord } from '../../../../shared/validation/plain-record'

export function isUsageLimitContinuationRow(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.turnItemId === 'string' &&
    value.turnItemId.length > 0 &&
    typeof value.resetsAt === 'number' &&
    Number.isFinite(value.resetsAt) &&
    value.resetFromSwitch === true
  )
}
