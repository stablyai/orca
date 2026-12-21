import type { ClaudeProfileDescriptor } from './claude-profile-paths'
import { ClaudeProfileSurfaceError } from './claude-profile-report'

export const CLAUDE_PROFILE_CLEANUP_VERSION = 1
export const isValidCleanupVersion = (cv: unknown): cv is number =>
  typeof cv === 'number' && Number.isSafeInteger(cv) && cv >= 1

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const err = (c: ClaudeProfileSurfaceError['code'], m: string) => new ClaudeProfileSurfaceError(c, m)
const distroOf = (p: ClaudeProfileDescriptor) =>
  p.target.runtime === 'wsl' ? p.target.distro : undefined

// Persist host-local identity in a stable key order for comparison.
function ownJson(v: unknown, a: unknown, r: unknown, d: unknown, cv?: number): string {
  const base = { version: v, accountId: a, runtime: r, distro: d }
  return JSON.stringify(cv === undefined ? base : { ...base, cleanupVersion: cv })
}

export const formatProfileMarkerRecord = (p: ClaudeProfileDescriptor, cv?: number): string =>
  ownJson(p.version, p.accountId, p.target.runtime, distroOf(p), cv)

const cmp = (v: unknown, a: unknown, r: unknown, d: unknown) =>
  ownJson(v, a, r, r === 'wsl' && typeof d === 'string' ? d.trim().toLowerCase() : d)

export function validateProfileMarkerObject(value: unknown, profile: ClaudeProfileDescriptor) {
  if (!isRec(value)) {
    throw err('unreadable', 'Claude profile marker is unreadable')
  }
  const { version: v, accountId: a, target: t } = profile
  const want = cmp(v, a, t.runtime, distroOf(profile))
  if (cmp(value.version, value.accountId, value.runtime, value.distro) !== want) {
    throw err('invalid-profile', 'Claude profile belongs to another account or target')
  }
  const cv = Object.hasOwn(value, 'cleanupVersion') ? value.cleanupVersion : undefined
  if (cv !== undefined && !isValidCleanupVersion(cv)) {
    throw err('invalid-profile', 'Claude profile cleanup version invalid')
  }
  return { cleanupVersion: cv ?? null }
}
