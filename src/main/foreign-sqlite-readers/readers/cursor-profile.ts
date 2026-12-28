import { existsSync } from 'node:fs'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import SyncDatabase from '../../sqlite/sync-database'
import {
  cursorProfileReadFailure,
  type CursorDesktopProfileReadResult
} from '../cursor-profile-result'

const TOKEN_KEY = 'cursorAuth/accessToken'
const EMAIL_KEY = 'cursorAuth/cachedEmail'
const MEMBERSHIP_KEY = 'cursorAuth/stripeMembershipType'
const SUBSCRIPTION_KEY = 'cursorAuth/stripeSubscriptionStatus'
const CACHED_TEAM_KEY = 'cursorAuth/cachedTeam'
const ADMIN_TEAM_KEY = 'adminSettings.cachedTeamId'
const OPEN_TIMEOUT_MS = 250

const rowsSchema = lazyZodSchema(() =>
  z.array(z.object({ key: z.unknown(), value: z.unknown() }).partial())
)

function valueAsString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString('utf8').trim() || null
  }
  return null
}

function positiveTeamId(value: unknown): string | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN
  return Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : null
}

/** `cachedTeam` is JSON; the admin setting is a bare id. */
function teamIdFromStored(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  const direct = positiveTeamId(raw)
  if (direct) {
    return direct
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'teamId' in parsed) {
      return positiveTeamId(parsed.teamId)
    }
  } catch {
    return null
  }
  return null
}

/** Open only in a worker: the database and its WAL can each be multiple gigabytes. */
export function readCursorProfile(dbPath: string): CursorDesktopProfileReadResult {
  if (!existsSync(dbPath)) {
    return { status: 'missing' }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, {
      foreignReadOnly: true,
      fileMustExist: true,
      timeout: OPEN_TIMEOUT_MS
    })
    const rows = rowsSchema.parse(
      db
        .prepare('SELECT key, value FROM ItemTable WHERE key IN (?, ?, ?, ?, ?, ?)')
        .all(
          TOKEN_KEY,
          EMAIL_KEY,
          MEMBERSHIP_KEY,
          SUBSCRIPTION_KEY,
          CACHED_TEAM_KEY,
          ADMIN_TEAM_KEY
        )
    )
    const byKey = new Map<string, string>()
    for (const row of rows) {
      const value = valueAsString(row.value)
      if (typeof row.key === 'string' && value) {
        byKey.set(row.key, value)
      }
    }
    return {
      status: 'ok',
      profile: {
        accessToken: byKey.get(TOKEN_KEY) ?? null,
        email: byKey.get(EMAIL_KEY) ?? null,
        membershipType: byKey.get(MEMBERSHIP_KEY) ?? null,
        subscriptionStatus: byKey.get(SUBSCRIPTION_KEY) ?? null,
        // The auth cache is the signed-in team; the admin setting is only a fallback.
        teamId:
          teamIdFromStored(byKey.get(CACHED_TEAM_KEY)) ??
          teamIdFromStored(byKey.get(ADMIN_TEAM_KEY))
      }
    }
  } catch {
    return cursorProfileReadFailure()
  } finally {
    db?.close()
  }
}
