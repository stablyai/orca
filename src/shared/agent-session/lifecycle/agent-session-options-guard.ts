export const MAX_OPTION_KEY_OR_VALUE = 512
const MAX_OPTIONS_COUNT = 32

export function isAgentSessionOptions(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value)
  return (
    entries.length <= MAX_OPTIONS_COUNT &&
    entries.every(
      ([k, v]) =>
        typeof k === 'string' &&
        k.length > 0 &&
        k.length <= MAX_OPTION_KEY_OR_VALUE &&
        typeof v === 'string' &&
        v.length > 0 &&
        v.length <= MAX_OPTION_KEY_OR_VALUE
    )
  )
}
