function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isUsageLimitContinuationRow(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    typeof value.turnItemId === 'string' &&
    value.turnItemId.length > 0 &&
    typeof value.resetsAt === 'number' &&
    Number.isFinite(value.resetsAt) &&
    typeof value.resetFromSwitch === 'boolean'
  )
}
