import type Database from '../sqlite/sync-database'
import { BotGroupTeamSchema, type BotGroupTeam } from '../../shared/bots/bot-group-team-schema'

function createBotGroupTeamTables(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_group_teams (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    record TEXT NOT NULL
  );`)
}

export class BotGroupTeamStore {
  constructor(private readonly db: Database) {
    createBotGroupTeamTables(db)
  }

  list(): BotGroupTeam[] {
    return this.db
      .prepare('SELECT record FROM bot_group_teams ORDER BY rowid DESC')
      .all()
      .flatMap((row) => {
        const parsed = BotGroupTeamSchema.safeParse(JSON.parse(String(row.record)))
        return parsed.success ? [parsed.data] : []
      })
  }

  find(id: string): BotGroupTeam | null {
    const row = this.db.prepare('SELECT record FROM bot_group_teams WHERE id = ?').get(id)
    if (!row) {
      return null
    }
    const parsed = BotGroupTeamSchema.safeParse(JSON.parse(String(row.record)))
    return parsed.success ? parsed.data : null
  }

  get(id: string): BotGroupTeam {
    const team = this.find(id)
    if (!team) {
      throw new Error('Team not found.')
    }
    return team
  }

  byRequestId(requestId: string): BotGroupTeam | null {
    const row = this.db
      .prepare('SELECT record FROM bot_group_teams WHERE request_id = ?')
      .get(requestId)
    if (!row) {
      return null
    }
    const parsed = BotGroupTeamSchema.safeParse(JSON.parse(String(row.record)))
    return parsed.success ? parsed.data : null
  }

  /** Inserts once per request id; a duplicate returns the record already stored. */
  insert(team: BotGroupTeam): { team: BotGroupTeam; inserted: boolean } {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO bot_group_teams(id, request_id, record) VALUES (?, ?, ?)')
      .run(team.id, team.requestId, JSON.stringify(team))
    if (Number(result.changes) > 0) {
      return { team, inserted: true }
    }
    const existing = this.byRequestId(team.requestId)
    if (!existing) {
      throw new Error('The team request id is already in use.')
    }
    return { team: existing, inserted: false }
  }

  put(team: BotGroupTeam): void {
    this.db
      .prepare(
        'INSERT INTO bot_group_teams(id, request_id, record) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET request_id = excluded.request_id, record = excluded.record'
      )
      .run(team.id, team.requestId, JSON.stringify(team))
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM bot_group_teams WHERE id = ?').run(id)
  }
}
