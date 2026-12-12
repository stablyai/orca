// The coordinator's copies of its fleet hosts' bots, one row per host and bot. Kept when the host is
// removed: that is what they are for.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../runtime/orchestration/db/lifecycle-write-transaction-runner'
import {
  HOST_BOT_COPY_RUNS_KEPT,
  type HostBotCopy,
  type HostBotCopyDefinition,
  type HostBotCopyRun
} from '../../../shared/bots/host-bot-copy'

export const HOST_BOT_COPY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_bot_copies (
  environment_id  TEXT NOT NULL,
  bot_id          TEXT NOT NULL,
  host_name       TEXT NOT NULL,
  -- JSON HostBotCopyDefinition
  definition      TEXT NOT NULL,
  -- JSON HostBotCopyRun[], newest first, at most HOST_BOT_COPY_RUNS_KEPT
  runs            TEXT NOT NULL,
  complete        INTEGER NOT NULL,
  copied_at       INTEGER NOT NULL,
  PRIMARY KEY (environment_id, bot_id)
);
`

/** What one answered read of a host says its bots are now. */
export type HostBotRead = {
  environmentId: string
  hostName: string
  bots: readonly {
    botId: string
    definition: HostBotCopyDefinition
    /** null: this read had no run history (an older host); the kept runs stay. */
    runs: readonly HostBotCopyRun[] | null
    complete: boolean
  }[]
}

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string') {
    return fallback
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only by saveHostBotRead below.
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

function copyOfRow(row: Record<string, unknown>): HostBotCopy | null {
  const definition = parseJson<HostBotCopyDefinition | null>(row.definition, null)
  if (
    typeof row.environment_id !== 'string' ||
    typeof row.bot_id !== 'string' ||
    typeof row.host_name !== 'string' ||
    !definition
  ) {
    return null
  }
  return {
    environmentId: row.environment_id,
    botId: row.bot_id,
    hostName: row.host_name,
    definition,
    runs: parseJson<HostBotCopyRun[]>(row.runs, []),
    complete: row.complete === 1,
    copiedAt: typeof row.copied_at === 'number' ? row.copied_at : 0
  }
}

/** The kept runs and the newly read ones, by id, newest first and bounded. */
export function mergedCopyRuns(
  kept: readonly HostBotCopyRun[],
  read: readonly HostBotCopyRun[]
): HostBotCopyRun[] {
  const byId = new Map(kept.map((run) => [run.id, run]))
  for (const run of read) {
    byId.set(run.id, run)
  }
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, HOST_BOT_COPY_RUNS_KEPT)
}

/** Keeps what a host answered: its bots now, with their runs merged into the kept ones. A bot the
 *  host no longer lists was deleted there, so its copy goes too. */
export function saveHostBotRead(db: OrchestrationDb, read: HostBotRead, now = Date.now()): void {
  const keptRows = db.db
    .prepare('SELECT * FROM host_bot_copies WHERE environment_id = ?')
    .all(read.environmentId)
  const kept = new Map(
    keptRows.flatMap((row) => {
      const copy = copyOfRow(row)
      return copy ? [[copy.botId, copy] as const] : []
    })
  )
  const upsert = db.db.prepare(
    `INSERT INTO host_bot_copies
       (environment_id, bot_id, host_name, definition, runs, complete, copied_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(environment_id, bot_id) DO UPDATE SET
       host_name = excluded.host_name, definition = excluded.definition, runs = excluded.runs,
       complete = excluded.complete, copied_at = excluded.copied_at`
  )
  const remove = db.db.prepare(
    'DELETE FROM host_bot_copies WHERE environment_id = ? AND bot_id = ?'
  )
  runLifecycleWriteTransaction(db.db, 'host_bot_copies_save', () => {
    const listed = new Set(read.bots.map((bot) => bot.botId))
    for (const botId of kept.keys()) {
      if (!listed.has(botId)) {
        remove.run(read.environmentId, botId)
      }
    }
    for (const bot of read.bots) {
      const before = kept.get(bot.botId)
      // An older host's roster-only answer keeps the automations an earlier full read saw.
      const definition =
        bot.complete || !before
          ? bot.definition
          : { ...bot.definition, automations: before.definition.automations }
      const runs = mergedCopyRuns(before?.runs ?? [], bot.runs ?? [])
      upsert.run(
        read.environmentId,
        bot.botId,
        read.hostName,
        JSON.stringify(definition),
        JSON.stringify(runs),
        bot.complete || before?.complete ? 1 : 0,
        now
      )
    }
  })
}

/** Every copy, or one host's, by host then bot name. */
export function listHostBotCopies(db: OrchestrationDb, environmentId?: string): HostBotCopy[] {
  const rows = environmentId
    ? db.db.prepare('SELECT * FROM host_bot_copies WHERE environment_id = ?').all(environmentId)
    : db.db.prepare('SELECT * FROM host_bot_copies').all()
  return rows
    .flatMap((row) => {
      const copy = copyOfRow(row)
      return copy ? [copy] : []
    })
    .sort(
      (a, b) =>
        a.hostName.localeCompare(b.hostName) ||
        a.environmentId.localeCompare(b.environmentId) ||
        a.definition.name.localeCompare(b.definition.name)
    )
}

export function getHostBotCopy(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): HostBotCopy | null {
  const row = db.db
    .prepare('SELECT * FROM host_bot_copies WHERE environment_id = ? AND bot_id = ?')
    .get(environmentId, botId)
  return row ? copyOfRow(row) : null
}

export function deleteHostBotCopy(
  db: OrchestrationDb,
  environmentId: string,
  botId: string
): boolean {
  return (
    db.db
      .prepare('DELETE FROM host_bot_copies WHERE environment_id = ? AND bot_id = ?')
      .run(environmentId, botId).changes > 0
  )
}

/** environmentId -> how many bots this coordinator keeps a copy of for that host; none absent. */
export function hostBotCopyCounts(db: OrchestrationDb): Map<string, number> {
  const rows = db.db
    .prepare('SELECT environment_id, COUNT(*) AS bots FROM host_bot_copies GROUP BY environment_id')
    .all()
  return new Map(
    rows.flatMap((row) =>
      typeof row.environment_id === 'string' && typeof row.bots === 'number' && row.bots > 0
        ? [[row.environment_id, row.bots] as const]
        : []
    )
  )
}
