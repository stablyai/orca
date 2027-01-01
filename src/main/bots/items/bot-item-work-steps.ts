// The steps each item's work went through, by its agents or the item itself. Kept beside the items, not
// as events: a step moves no version, unseen mark or last activity.
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import {
  BOT_ITEM_WORK_STEP_AGENT_KINDS,
  BOT_ITEM_WORK_STEP_STATUSES,
  type BotItemWorkStep,
  type BotItemWorkStepAgent
} from '#shared/bots/items/bot-item-work-step'
import { integer, optionalInteger, optionalText, text } from './bot-items-rows'

export type BotItemNewWorkStep = {
  itemUid: string
  agent: BotItemWorkStepAgent | null
  text: string
  status: 'planned' | 'working'
  /** When it started; a planned step keeps none. */
  at: number
}

/** Created on open rather than as a migration step, which would make the file read-only to the previous
 *  release. No CHECKs: SQLite changes one only by copying the table. */
export function ensureItemWorkStepsTable(db: SyncDatabase): void {
  db.exec(`CREATE TABLE IF NOT EXISTS item_work_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_uid TEXT NOT NULL,
    agent_kind TEXT,
    agent_ref TEXT,
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER,
    ended_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_item_work_steps_item ON item_work_steps(item_uid, id);
  CREATE INDEX IF NOT EXISTS idx_item_work_steps_agent ON item_work_steps(agent_kind, agent_ref, id)
    WHERE agent_ref IS NOT NULL;`)
}

/** A display read can open the file before this release's writer has made the table. */
const hasItemWorkStepsTable = (db: SyncDatabase): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_work_steps'")
      .get()
  )

/** Null for a status or agent kind only a newer build knows. */
function workStepOf(row: SqliteRow): BotItemWorkStep | null {
  const status = BOT_ITEM_WORK_STEP_STATUSES.find((entry) => entry === row.status)
  const kind = BOT_ITEM_WORK_STEP_AGENT_KINDS.find((entry) => entry === row.agent_kind)
  if (!status || (!kind && row.agent_kind !== null)) {
    return null
  }
  return {
    id: integer(row, 'id'),
    agent: kind ? { kind, ref: optionalText(row, 'agent_ref') ?? '' } : null,
    text: text(row, 'text'),
    status,
    startedAt: optionalInteger(row, 'started_at'),
    endedAt: optionalInteger(row, 'ended_at')
  }
}

/** The item's steps, in order. */
export function readItemWorkSteps(db: SyncDatabase, itemUid: string): BotItemWorkStep[] {
  return hasItemWorkStepsTable(db)
    ? db
        .prepare('SELECT * FROM item_work_steps WHERE item_uid = ? ORDER BY id')
        .all(itemUid)
        .flatMap((row) => workStepOf(row) ?? [])
    : []
}

/** One agent's steps, in order, on every item it worked on. */
export function readAgentWorkSteps(
  db: SyncDatabase,
  agent: BotItemWorkStepAgent
): (BotItemWorkStep & { itemUid: string })[] {
  return hasItemWorkStepsTable(db)
    ? db
        .prepare('SELECT * FROM item_work_steps WHERE agent_kind = ? AND agent_ref = ? ORDER BY id')
        .all(agent.kind, agent.ref)
        .flatMap((row) => {
          const step = workStepOf(row)
          return step ? [{ ...step, itemUid: text(row, 'item_uid') }] : []
        })
    : []
}

/** Adds a step after the others; answers its id. */
export function insertItemWorkStep(db: SyncDatabase, step: BotItemNewWorkStep): number {
  return Number(
    db
      .prepare(
        `INSERT INTO item_work_steps (item_uid, agent_kind, agent_ref, text, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        step.itemUid,
        step.agent?.kind ?? null,
        step.agent?.ref ?? null,
        step.text,
        step.status,
        step.status === 'planned' ? null : step.at
      ).lastInsertRowid
  )
}

/** False when it had already ended, whose first end stands, or is not there. */
export function endItemWorkStep(
  db: SyncDatabase,
  id: number,
  status: 'completed' | 'failed' | 'stopped',
  at: number
): boolean {
  return (
    Number(
      db
        .prepare(
          'UPDATE item_work_steps SET status = ?, ended_at = ? WHERE id = ? AND ended_at IS NULL'
        )
        .run(status, at, id).changes
    ) > 0
  )
}
