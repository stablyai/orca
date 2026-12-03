export type OpenCodeCredentialDatabaseGoKeyRead =
  | { status: 'found'; key: string }
  | { status: 'missing' }
  | { status: 'unreadable' }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function keyFromCredentialRecord(value: unknown, kind: string): string | null {
  if (!isRecord(value) || value.type !== kind) {
    return null
  }
  return trimmedKey(value.key)
}

export function trimmedKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export function parseOpenCodeGoKeyResult(
  value: unknown
): OpenCodeCredentialDatabaseGoKeyRead | null {
  if (!isRecord(value)) {
    return null
  }
  if (value.status === 'found' && typeof value.key === 'string' && value.key.length) {
    return { status: 'found', key: value.key }
  }
  if (value.status === 'unreadable' || value.status === 'missing') {
    return { status: value.status }
  }
  return null
}
