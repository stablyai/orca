/** `omitNullKeys` drops null-valued keys; null array items stay. */
export function formatJsonLine(value: unknown, omitNullKeys = false): string {
  return JSON.stringify(
    value,
    omitNullKeys ? (_key, entry) => (entry === null ? undefined : entry) : undefined
  )
}
