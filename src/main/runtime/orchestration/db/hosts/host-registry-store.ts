import { z } from 'zod'
import type { OrchestrationDb } from '../orchestration-db'
import { noteHostStateWritten } from './host-state-observers'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { COMPUTER_USE_STATES } from '../../../../../shared/orchestration/hosts/host-fleet-role-contract'
import {
  HOST_CLASSES,
  HOST_TRUST_TIERS,
  WORK_WEIGHTS,
  defaultHostSettings,
  type HostFacts,
  type HostSettings
} from '../../../../../shared/orchestration/hosts/host-registry-contract'

/** One row per host this coordinator has settings or facts for; created with the tables on open.
 *  Settings are the owner's; facts are what the host last said about itself. */
export const HOST_REGISTRY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_registry (
  environment_id     TEXT PRIMARY KEY,
  host_class         TEXT NOT NULL,
  accepts            TEXT NOT NULL,
  trust              TEXT NOT NULL CHECK(trust IN ('owner', 'restricted', 'none')),
  labels             TEXT NOT NULL DEFAULT '{}',
  max_workers        INTEGER,
  -- The pairing the settings were given under; another pairing behind the same ID gets none of them.
  peer_fingerprint   TEXT,
  installation_id    TEXT,
  identity_changed_at TEXT,
  facts              TEXT,
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);
`

type HostRow = {
  environment_id: string
  host_class: string
  accepts: string
  trust: string
  labels: string
  max_workers: number | null
  peer_fingerprint: string | null
  installation_id: string | null
  identity_changed_at: string | null
  facts: string | null
}

export type StoredHost = HostSettings & {
  environmentId: string
  peerFingerprint: string | null
  installationId: string | null
  identityChangedAt: string | null
  facts: HostFacts | null
}

const Labels = lazyZodSchema(() => z.record(z.string(), z.string()))
const Facts = lazyZodSchema(() =>
  z.object({
    os: z.string().nullable(),
    appVersion: z.string().nullable(),
    machineName: z.string().nullable(),
    installationId: z.string().nullable(),
    agents: z.array(z.string()).nullable(),
    resources: z
      .object({
        ramTotalMib: z.number(),
        ramAvailableMib: z.number(),
        cpuCount: z.number(),
        load1: z.number().nullable(),
        diskFreeMib: z.number().nullable(),
        diskTotalMib: z.number().nullable().optional(),
        pnpmStore: z.boolean()
      })
      .nullable()
      .optional(),
    computerUse: z
      .object({ state: z.enum(COMPUTER_USE_STATES), reason: z.string().nullable() })
      .nullable()
      .optional(),
    observedAt: z.string()
  })
)

function parseJson<T>(
  schema: { safeParse(value: unknown): z.ZodSafeParseResult<T> },
  text: string | null
): T | null {
  if (text === null) {
    return null
  }
  try {
    const parsed = schema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function fromRow(row: HostRow): StoredHost {
  const defaults = defaultHostSettings(row.environment_id)
  const accepts = row.accepts
    .split(',')
    .flatMap((weight) => WORK_WEIGHTS.filter((known) => known === weight))
  return {
    environmentId: row.environment_id,
    hostClass: HOST_CLASSES.find((c) => c === row.host_class) ?? defaults.hostClass,
    accepts,
    trust: HOST_TRUST_TIERS.find((t) => t === row.trust) ?? 'none',
    labels: parseJson(Labels, row.labels) ?? {},
    maxWorkers: row.max_workers,
    peerFingerprint: row.peer_fingerprint,
    installationId: row.installation_id,
    identityChangedAt: row.identity_changed_at,
    facts: parseJson(Facts, row.facts)
  }
}

export function getStoredHost(db: OrchestrationDb, environmentId: string): StoredHost | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  const row = db.db
    .prepare('SELECT * FROM host_registry WHERE environment_id = ?')
    .get(environmentId) as HostRow | undefined
  return row ? fromRow(row) : null
}

export function listStoredHosts(db: OrchestrationDb): StoredHost[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  const rows = db.db.prepare('SELECT * FROM host_registry').all() as HostRow[]
  return rows.map(fromRow)
}

/**
 * The host's settings, its defaults when the owner never set any. Settings given under another
 * pairing (a re-pair, or another machine behind the same ID) keep their labels but no trust.
 */
export function hostSettings(
  db: OrchestrationDb,
  environmentId: string,
  peerFingerprint: string | null
): HostSettings {
  const stored = getStoredHost(db, environmentId)
  if (!stored) {
    return defaultHostSettings(environmentId)
  }
  return stored.peerFingerprint === peerFingerprint ? stored : { ...stored, trust: 'none' }
}

export function writeHostSettings(
  db: OrchestrationDb,
  environmentId: string,
  settings: HostSettings,
  peerFingerprint: string | null
): void {
  db.db
    .prepare(
      `INSERT INTO host_registry
         (environment_id, host_class, accepts, trust, labels, max_workers, peer_fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(environment_id) DO UPDATE SET
         host_class = excluded.host_class, accepts = excluded.accepts, trust = excluded.trust,
         labels = excluded.labels, max_workers = excluded.max_workers,
         peer_fingerprint = excluded.peer_fingerprint,
         identity_changed_at = CASE WHEN excluded.trust = host_registry.trust
           THEN host_registry.identity_changed_at ELSE NULL END,
         updated_at = datetime('now')`
    )
    .run(
      environmentId,
      settings.hostClass,
      settings.accepts.join(','),
      settings.trust,
      JSON.stringify(settings.labels),
      settings.maxWorkers,
      peerFingerprint
    )
}

/** Sets one host's worker limit (null: none) when it differs, keeping its other settings. */
export function setHostMaxWorkers(
  db: OrchestrationDb,
  environmentId: string,
  maxWorkers: number | null
): void {
  const stored = getStoredHost(db, environmentId)
  if (!stored || stored.maxWorkers === maxWorkers) {
    return
  }
  db.db
    .prepare(
      `UPDATE host_registry SET max_workers = ?, updated_at = datetime('now') WHERE environment_id = ?`
    )
    .run(maxWorkers, environmentId)
}

/**
 * Records what the host said about itself. The first installation ID it reports is its identity;
 * a different one later is another machine (or a re-imaged one) behind the same pairing, so its
 * trust drops to none until the owner sets it again.
 */
export function recordHostFacts(
  db: OrchestrationDb,
  environmentId: string,
  facts: HostFacts,
  peerFingerprint: string | null
): { identityChanged: boolean } {
  // Synchronous statements with no await between them: nothing else writes in between.
  const stored = getStoredHost(db, environmentId)
  if (!stored) {
    writeHostSettings(db, environmentId, defaultHostSettings(environmentId), peerFingerprint)
  }
  const changed =
    !!stored?.installationId &&
    !!facts.installationId &&
    stored.installationId !== facts.installationId
  db.db
    .prepare(
      `UPDATE host_registry SET facts = ?1,
         trust = CASE WHEN ?2 THEN 'none' ELSE trust END,
         installation_id = CASE WHEN ?2 THEN ?3 ELSE COALESCE(installation_id, ?3) END,
         identity_changed_at = CASE WHEN ?2 THEN datetime('now') ELSE identity_changed_at END
       WHERE environment_id = ?4`
    )
    .run(JSON.stringify(facts), changed ? 1 : 0, facts.installationId, environmentId)
  noteHostStateWritten(environmentId)
  return { identityChanged: changed }
}
