/** Why Orca itself began a stop that isn't proven yet, kept on the row so a restart still knows it. */
export const PENDING_STOP_REASON_OPTION = 'pendingStopReason'

function parseOptions(startOptions: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(startOptions)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed))
      : null
  } catch {
    return null
  }
}

export function readPendingStopReason(startOptions: string): string | null {
  const reason = parseOptions(startOptions)?.[PENDING_STOP_REASON_OPTION]
  return typeof reason === 'string' ? reason : null
}

export function withPendingStopReason(startOptions: string, reason: string): string {
  const options = parseOptions(startOptions)
  return options
    ? JSON.stringify({ ...options, [PENDING_STOP_REASON_OPTION]: reason })
    : startOptions
}

/** The column change that forgets the reason; none when the row holds none. */
export function forgetPendingStopReason(startOptions: string): { start_options?: string } {
  const options = parseOptions(startOptions)
  if (!options || !(PENDING_STOP_REASON_OPTION in options)) {
    return {}
  }
  const { [PENDING_STOP_REASON_OPTION]: _reason, ...rest } = options
  return { start_options: JSON.stringify(rest) }
}
