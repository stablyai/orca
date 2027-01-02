/** Reads a CLI's JSON without Zod, which the bridge's own small process stays free of. */
export function jsonField(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined
}

export function jsonList(value: unknown, key: string): unknown[] {
  const list = jsonField(value, key)
  return Array.isArray(list) ? list : []
}

/** Undefined for a line that is no JSON. */
export function parseCliJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
