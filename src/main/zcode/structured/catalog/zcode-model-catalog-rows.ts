/** The `{value, label}` effort menu a `reasoning.levels` or `thoughtLevel.available` block carries. */
export function readZcodeLevelChoices(levels: unknown): { value: string; label: string }[] {
  const rows = Array.isArray(levels) ? levels : []
  return rows.flatMap((level) => {
    const item = readRecord(level)
    const value = readString(item?.value)
    return value ? [{ value, label: readString(item?.label) ?? value }] : []
  })
}

export function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
      (value as Record<string, unknown>)
    : null
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
