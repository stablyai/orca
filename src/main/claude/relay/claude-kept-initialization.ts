export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The kept agent's answer to the first app's `initialize`. */
export function keptInitialization(line: string | null): unknown {
  if (line === null) {
    return {}
  }
  try {
    const message: unknown = JSON.parse(line)
    const response = isRecord(message) && isRecord(message.response) ? message.response : null
    return response && 'response' in response ? response.response : {}
  } catch {
    return {}
  }
}
