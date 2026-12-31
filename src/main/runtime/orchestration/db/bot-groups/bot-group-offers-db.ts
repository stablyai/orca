import { BotGroupOfferSchema, type BotGroupOffer } from '#shared/bots/groups/bot-group-offer'
import type Database from '../../../../sqlite/sync-database'
import { parseRecord } from './bot-group-records-db'

export const BOT_GROUP_OFFER_GENERATIONS_LIMIT = 200

export type BotGroupOfferGenerationsPage = {
  generations: Record<string, number>
  truncated: boolean
}

export type StoredBotGroupOfferRecord = {
  offer: BotGroupOffer
  generation: number
  published: boolean
  sessionId: string | null
  acceptedGroupId: string | null
}

function offerTableColumns(db: Database.Database): Set<string> | null {
  const hasTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_group_offers'")
    .get()
  if (!hasTable) {
    return null
  }
  const columns = new Set<string>()
  for (const col of db.prepare('PRAGMA table_info(bot_group_offers)').all()) {
    if (typeof col.name === 'string') {
      columns.add(col.name)
    }
  }
  return columns
}

export function ensureBotGroupOffersTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_offers (
    offer_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    record TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1,
    published INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    accepted_group_id TEXT
  );`)
  const columns = db.prepare('PRAGMA table_info(bot_group_offers)').all()
  if (!columns.some((col) => col.name === 'generation')) {
    db.exec('ALTER TABLE bot_group_offers ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;')
  }
  if (!columns.some((col) => col.name === 'published')) {
    // Old rows without publication evidence stay unpublished so acceptance verifies them in the journal.
    db.exec('ALTER TABLE bot_group_offers ADD COLUMN published INTEGER NOT NULL DEFAULT 0;')
  }
  if (!columns.some((col) => col.name === 'session_id')) {
    db.exec('ALTER TABLE bot_group_offers ADD COLUMN session_id TEXT;')
  }
  // Covering partial index aligned with the ORDER BY offer_id DESC listing query below.
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_bot_group_offers_reopened ON bot_group_offers(offer_id, generation) WHERE generation > 1 AND accepted_group_id IS NULL;'
  )
}

export class BotGroupOfferStore {
  constructor(private readonly db: Database.Database) {}

  saveBotGroupOffer(offer: BotGroupOffer, sessionId?: string): void {
    this.db
      .prepare(
        'INSERT INTO bot_group_offers(offer_id, bot_id, record, generation, published, session_id) VALUES (?, ?, ?, 1, 0, ?) ON CONFLICT(offer_id) DO NOTHING'
      )
      .run(offer.offerId, offer.botId, JSON.stringify(offer), sessionId ?? null)
  }

  markBotGroupOfferPublished(offerId: string): void {
    this.db.prepare('UPDATE bot_group_offers SET published = 1 WHERE offer_id = ?').run(offerId)
  }

  deleteBotGroupOffer(offerId: string): void {
    this.db
      .prepare(
        'DELETE FROM bot_group_offers WHERE offer_id = ? AND accepted_group_id IS NULL AND published = 0'
      )
      .run(offerId)
  }

  getBotGroupOffer(offerId: string): StoredBotGroupOfferRecord | null {
    const row = this.db
      .prepare(
        'SELECT record, generation, published, session_id, accepted_group_id FROM bot_group_offers WHERE offer_id = ?'
      )
      .get(offerId)
    if (!row) {
      return null
    }
    const offer = BotGroupOfferSchema.safeParse(parseRecord(row.record)).data
    if (!offer || offer.offerId !== offerId) {
      return null
    }
    const generation =
      typeof row.generation === 'number' && row.generation >= 1 ? row.generation : 1
    return {
      offer,
      generation,
      published: row.published === 1,
      sessionId: typeof row.session_id === 'string' ? row.session_id : null,
      acceptedGroupId: typeof row.accepted_group_id === 'string' ? row.accepted_group_id : null
    }
  }

  getBotGroupOfferGeneration(offerId: string): number | null {
    const columns = offerTableColumns(this.db)
    if (!columns || !columns.has('generation')) {
      return null
    }
    const row = this.db
      .prepare('SELECT generation FROM bot_group_offers WHERE offer_id = ?')
      .get(offerId)
    if (!row) {
      return null
    }
    return typeof row.generation === 'number' && row.generation >= 1 ? row.generation : 1
  }

  recordBotGroupOfferAccepted(offerId: string, groupId: string): void {
    this.db
      .prepare('UPDATE bot_group_offers SET accepted_group_id = ? WHERE offer_id = ?')
      .run(groupId, offerId)
  }

  reopenBotGroupOfferForGroup(groupId: string): void {
    this.db
      .prepare(
        'UPDATE bot_group_offers SET generation = generation + 1, accepted_group_id = NULL WHERE accepted_group_id = ?'
      )
      .run(groupId)
  }

  /** Reopened, unaccepted offers only, read in covering partial-index order and bounded to LIMIT. */
  listBotGroupOfferGenerations(): BotGroupOfferGenerationsPage {
    const columns = offerTableColumns(this.db)
    if (!columns || !columns.has('generation') || !columns.has('accepted_group_id')) {
      return { generations: {}, truncated: false }
    }
    const rows = this.db
      .prepare(
        'SELECT offer_id, generation FROM bot_group_offers WHERE generation > 1 AND accepted_group_id IS NULL ORDER BY offer_id DESC LIMIT ?'
      )
      .all(BOT_GROUP_OFFER_GENERATIONS_LIMIT + 1)
    const truncated = rows.length > BOT_GROUP_OFFER_GENERATIONS_LIMIT
    const slice = truncated ? rows.slice(0, BOT_GROUP_OFFER_GENERATIONS_LIMIT) : rows
    const generations: Record<string, number> = {}
    for (const row of slice) {
      if (typeof row.offer_id === 'string' && typeof row.generation === 'number') {
        generations[row.offer_id] = row.generation
      }
    }
    return { generations, truncated }
  }
}
