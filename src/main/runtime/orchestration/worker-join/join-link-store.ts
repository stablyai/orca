import { z } from 'zod'
import type { OrchestrationDb } from '../db/orchestration-db'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  HOST_TRUST_TIERS,
  type HostTrustTier
} from '../../../../shared/orchestration/hosts/host-registry-contract'
import {
  HOST_JOIN_LINK_DEFAULT_TTL_SECONDS,
  JOIN_LINK_KINDS,
  type CoordinatorJoinEndpoint,
  type JoinLinkKind,
  type JoinLinkSummary,
  type WorkerJoinLinkCreateResult
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { WORKER_JOIN_ERROR_CODES } from '../../../../shared/orchestration/worker-join/worker-join-methods'
import { encodeWorkerJoinLink } from '../../../../shared/orchestration/worker-join/worker-join-link'
import { hashSecret, randomToken, secretMatchesHash } from './worker-join-secrets'

export type JoinLinkInput = {
  kind: JoinLinkKind
  pool?: string
  label?: string
  trust: HostTrustTier
  ttlSeconds?: number
}

const LinkRow = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    kind: z.enum(JOIN_LINK_KINDS),
    pool: z.string().nullable(),
    label: z.string().nullable(),
    trust: z.enum(HOST_TRUST_TIERS),
    secret_hash: z.string(),
    uses: z.number(),
    max_uses: z.number().nullable(),
    created_at: z.string(),
    expires_at: z.string().nullable(),
    revoked_at: z.string().nullable()
  })
)
type LinkRowValue = z.infer<typeof LinkRow>

function summary(row: LinkRowValue): JoinLinkSummary {
  return {
    id: row.id,
    kind: row.kind,
    pool: row.pool,
    label: row.label,
    trust: row.trust,
    uses: row.uses,
    maxUses: row.max_uses,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at
  }
}

function readLink(db: OrchestrationDb, id: string): LinkRowValue | null {
  const row = db.db.prepare('SELECT * FROM worker_join_links WHERE id = ?').get(id)
  return row ? LinkRow.parse(row) : null
}

/** Mints a link; the returned `link` carries the secret and is the only copy of it. */
export function mintJoinLink(
  db: OrchestrationDb,
  input: JoinLinkInput,
  endpoint: CoordinatorJoinEndpoint,
  now = Date.now()
): WorkerJoinLinkCreateResult {
  const id = randomToken(12)
  const secret = randomToken(32)
  // Host links are short-lived and single-use; pool links live until revoked (seats cap them).
  const ttl =
    input.kind === 'host'
      ? (input.ttlSeconds ?? HOST_JOIN_LINK_DEFAULT_TTL_SECONDS)
      : input.ttlSeconds
  const expiresAt = ttl === undefined ? null : new Date(now + ttl * 1000).toISOString()
  db.db
    .prepare(
      `INSERT INTO worker_join_links (id, kind, pool, label, trust, secret_hash, max_uses, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.kind,
      input.pool ?? null,
      input.label ?? null,
      input.trust,
      hashSecret(secret),
      input.kind === 'host' ? 1 : null,
      new Date(now).toISOString(),
      expiresAt
    )
  const link = encodeWorkerJoinLink({
    kind: input.kind,
    coordinator: endpoint,
    tokenId: id,
    secret
  })
  return { link, summary: summary(readLink(db, id)!) }
}

export function listJoinLinks(db: OrchestrationDb): JoinLinkSummary[] {
  return db.db
    .prepare('SELECT * FROM worker_join_links ORDER BY created_at DESC')
    .all()
    .map((row) => summary(LinkRow.parse(row)))
}

export function revokeJoinLink(db: OrchestrationDb, id: string, now = Date.now()): boolean {
  const result = db.db
    .prepare('UPDATE worker_join_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .run(new Date(now).toISOString(), id)
  return Number(result.changes) > 0
}

export function revokePoolLinks(db: OrchestrationDb, pool: string, now = Date.now()): number {
  const result = db.db
    .prepare('UPDATE worker_join_links SET revoked_at = ? WHERE pool = ? AND revoked_at IS NULL')
    .run(new Date(now).toISOString(), pool)
  return Number(result.changes)
}

export type JoinLinkCheck =
  | { ok: true; link: JoinLinkSummary }
  | { ok: false; code: (typeof WORKER_JOIN_ERROR_CODES)[keyof typeof WORKER_JOIN_ERROR_CODES] }

/** Whether this secret may join now; does not use the link up (see `consumeJoinLink`). */
export function checkJoinLink(
  db: OrchestrationDb,
  id: string,
  secret: string,
  now = Date.now()
): JoinLinkCheck {
  const row = readLink(db, id)
  // An unknown id and a wrong secret answer alike, so ids cannot be probed.
  if (!row || !secretMatchesHash(secret, row.secret_hash)) {
    return { ok: false, code: WORKER_JOIN_ERROR_CODES.linkInvalid }
  }
  if (row.revoked_at) {
    return { ok: false, code: WORKER_JOIN_ERROR_CODES.linkRevoked }
  }
  if (row.expires_at && Date.parse(row.expires_at) <= now) {
    return { ok: false, code: WORKER_JOIN_ERROR_CODES.linkExpired }
  }
  if (row.max_uses !== null && row.uses >= row.max_uses) {
    return { ok: false, code: WORKER_JOIN_ERROR_CODES.linkUsed }
  }
  return { ok: true, link: summary(row) }
}

/** Counts one admitted join; false when a concurrent join used the last use first. */
export function consumeJoinLink(db: OrchestrationDb, id: string): boolean {
  const result = db.db
    .prepare(
      `UPDATE worker_join_links SET uses = uses + 1
       WHERE id = ? AND revoked_at IS NULL AND (max_uses IS NULL OR uses < max_uses)`
    )
    .run(id)
  return Number(result.changes) > 0
}

/** Gives back a use when the join it admitted failed before the worker was registered. */
export function releaseJoinLink(db: OrchestrationDb, id: string): void {
  db.db.prepare('UPDATE worker_join_links SET uses = uses - 1 WHERE id = ? AND uses > 0').run(id)
}
