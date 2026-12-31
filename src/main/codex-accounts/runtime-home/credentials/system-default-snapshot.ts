import type { CodexSystemDefaultSnapshot } from '../runtime-home-service-types'

/** Throws on invalid JSON; null for JSON that is no snapshot. */
export function parseSystemDefaultSnapshot(rawContents: string): CodexSystemDefaultSnapshot | null {
  const parsed: unknown = JSON.parse(rawContents)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  // Accept legacy raw-auth snapshots so upgrades retain credentials.
  if (!('authJson' in parsed)) {
    return { authJson: rawContents }
  }
  const { authJson } = parsed
  return typeof authJson === 'string' || authJson === null ? { authJson } : null
}
