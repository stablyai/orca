import { existsSync } from 'node:fs'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import SyncDatabase from '../../sqlite/sync-database'
import {
  kiroCliCredentialsReadFailure,
  type KiroCliAuthKind,
  type KiroCliCredentials,
  type KiroCliCredentialsReadResult
} from '../kiro-cli-credentials-result'

const TOKEN_KEYS: readonly (readonly [string, KiroCliAuthKind])[] = [
  ['kirocli:odic:token', 'odic'],
  ['kirocli:social:token', 'social'],
  ['kirocli:external-idp:token', 'external-idp']
]
const PROFILE_KEY = 'api.codewhisperer.profile'
const OPEN_TIMEOUT_MS = 250

const rowsSchema = lazyZodSchema(() =>
  z.array(z.object({ key: z.unknown(), value: z.unknown() }).partial())
)
const rowSchema = lazyZodSchema(() => z.object({ value: z.unknown() }).partial().optional())
// Only allowlisted fields survive parsing; refresh_token is dropped inside the worker.
const tokenSchema = lazyZodSchema(() =>
  z.object({
    access_token: z.string().min(1).optional(),
    accessToken: z.string().min(1).optional(),
    expires_at: z.string().min(1).optional(),
    expiresAt: z.string().min(1).optional(),
    region: z.string().min(1).optional(),
    profile_arn: z.string().min(1).optional(),
    profileArn: z.string().min(1).optional()
  })
)
const profileSchema = lazyZodSchema(() => z.object({ arn: z.string().min(1) }))

function valueAsText(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString('utf8').trim() || null
  }
  return null
}

function parseTokenRecord(rawText: string): {
  accessToken: string
  expiresAt: string | null
  region: string | null
  profileArn: string | null
} | null {
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch {
    return null
  }
  const parsed = tokenSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const accessToken = parsed.data.access_token ?? parsed.data.accessToken
  if (!accessToken) {
    return null
  }
  return {
    accessToken,
    expiresAt: parsed.data.expires_at ?? parsed.data.expiresAt ?? null,
    region: parsed.data.region ?? null,
    profileArn: parsed.data.profile_arn ?? parsed.data.profileArn ?? null
  }
}

function tokenExpiryMs(expiresAt: string | null): number {
  if (!expiresAt) {
    return Number.POSITIVE_INFINITY
  }
  const ms = Date.parse(expiresAt)
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY
}

function pickBestToken(
  candidates: readonly {
    accessToken: string
    expiresAt: string | null
    region: string | null
    profileArn: string | null
    authKind: KiroCliAuthKind
  }[]
) {
  let best = candidates[0]
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]
    if (tokenExpiryMs(candidate.expiresAt) > tokenExpiryMs(best.expiresAt)) {
      best = candidate
    }
  }
  return best
}

function readProfileArn(db: SyncDatabase): string | null {
  try {
    const row = rowSchema.parse(
      db.prepare('SELECT value FROM state WHERE key = ?').get(PROFILE_KEY)
    )
    const text = valueAsText(row?.value)
    if (!text) {
      return null
    }
    const parsed = profileSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.arn : null
  } catch {
    return null
  }
}

/** Open only in a worker: kiro-cli holds this database open during sessions. */
export function readKiroCliCredentials(dbPath: string): KiroCliCredentialsReadResult {
  if (!existsSync(dbPath)) {
    return { status: 'missing' }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: OPEN_TIMEOUT_MS })
    const rows = rowsSchema.parse(
      db
        .prepare('SELECT key, value FROM auth_kv WHERE key IN (?, ?, ?)')
        .all(TOKEN_KEYS[0][0], TOKEN_KEYS[1][0], TOKEN_KEYS[2][0])
    )
    const rawByKey = new Map<string, string>()
    for (const row of rows) {
      const text = valueAsText(row.value)
      if (typeof row.key === 'string' && text) {
        rawByKey.set(row.key, text)
      }
    }
    if (rawByKey.size === 0) {
      return { status: 'missing' }
    }
    const parsedCandidates: (Omit<KiroCliCredentials, 'profileArn'> & {
      profileArn: string | null
    })[] = []
    for (const [key, authKind] of TOKEN_KEYS) {
      const raw = rawByKey.get(key)
      if (!raw) {
        continue
      }
      const parsed = parseTokenRecord(raw)
      if (parsed) {
        parsedCandidates.push({ ...parsed, authKind })
      }
    }
    if (parsedCandidates.length === 0) {
      return kiroCliCredentialsReadFailure()
    }
    const chosen = pickBestToken(parsedCandidates)
    const stateProfileArn = readProfileArn(db)
    return {
      status: 'ok',
      credentials: {
        accessToken: chosen.accessToken,
        expiresAt: chosen.expiresAt,
        profileArn: stateProfileArn ?? chosen.profileArn,
        region: chosen.region,
        authKind: chosen.authKind
      }
    }
  } catch {
    return kiroCliCredentialsReadFailure()
  } finally {
    db?.close()
  }
}
