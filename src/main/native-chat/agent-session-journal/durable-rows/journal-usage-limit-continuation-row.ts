import { isPlainRecord } from '../../../../shared/validation/plain-record'

export function isUsageLimitContinuationRow(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.turnItemId === 'string' &&
    value.turnItemId.length > 0 &&
    ((value.resetFromSwitch === false && value.resetsAt === undefined) ||
      (typeof value.resetsAt === 'number' && Number.isFinite(value.resetsAt))) &&
    typeof value.resetFromSwitch === 'boolean'
  )
}
