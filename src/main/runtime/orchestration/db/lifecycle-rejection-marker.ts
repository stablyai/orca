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

export function readLifecycleRejectionMarker(
  payload: string | Record<string, unknown> | null
): { code: string; reason: string } | undefined {
  try {
    const value: unknown = typeof payload === 'string' ? JSON.parse(payload) : payload
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !('_orcaLifecycleRejection' in value)
    ) {
      return undefined
    }
    const marker = value._orcaLifecycleRejection
    if (
      marker &&
      typeof marker === 'object' &&
      !Array.isArray(marker) &&
      'code' in marker &&
      typeof marker.code === 'string' &&
      'reason' in marker &&
      typeof marker.reason === 'string'
    ) {
      return { code: marker.code, reason: marker.reason }
    }
    return undefined
  } catch {
    return undefined
  }
}

export function hasLifecycleRejectionMarker(payload: string | null): boolean {
  return readLifecycleRejectionMarker(payload) !== undefined
}

export function reservedLifecycleRejection(type: string): {
  code: 'invalid_payload'
  reason: string
} {
  return {
    code: 'invalid_payload',
    reason: `${type} payload contains Orca's reserved lifecycle rejection marker.`
  }
}
