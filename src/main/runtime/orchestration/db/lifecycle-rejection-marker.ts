export function addLifecycleRejectionMarker(
  payload: string | null,
  code: string,
  reason: string
): string {
  let parsed: Record<string, unknown> = {}
  try {
    const value: unknown = payload ? JSON.parse(payload) : {}
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>
    }
  } catch {
    // Authority reconciliation only reaches this path with object payloads.
  }
  return JSON.stringify({
    ...parsed,
    _orcaLifecycleRejection: { code, reason }
  })
}

export function hasLifecycleRejectionMarker(payload: string | null): boolean {
  return lifecycleRejectionCode(payload) !== undefined
}

export function lifecycleRejectionCode(payload: string | null): string | undefined {
  try {
    const value: unknown = JSON.parse(payload ?? 'null')
    if (!value || typeof value !== 'object' || !('_orcaLifecycleRejection' in value)) {
      return undefined
    }
    const marker = value._orcaLifecycleRejection
    if (
      marker &&
      typeof marker === 'object' &&
      'code' in marker &&
      typeof marker.code === 'string' &&
      'reason' in marker &&
      typeof marker.reason === 'string'
    ) {
      return marker.code
    }
  } catch {
    return undefined
  }
  return undefined
}
