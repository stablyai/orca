import type Database from '../../../sqlite/sync-database'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  forkDependencies,
  mapBodyLinks,
  omitForkPresentation
} from '../../agent-session-wire/acquisition/structured-agent-session-fork-snapshot'
import {
  readJournalDomainDisplayedRow,
  readJournalDomainStopStates,
  type JournalDomainItemTarget
} from '../items/journal-domain-item-display'
import { journalCanonicalItemId } from '../history/journal-sql-item-reads'
import type { JournalForkPreparationInput } from './journal-fork-preparation'
import { journalForkRowBytes } from './journal-fork-workspace'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_COMPRESSED_WIRE_VERSION } from '../items/journal-domain-item-wire'

/** One dependency item and scalar admission metadata survive a bounded capture step. */
export class JournalForkCapture {
  private after = 0
  private edges?: Generator<readonly [string, string]>
  private keptName?: (id: string) => string

  constructor(
    private readonly db: Database.Database,
    private readonly target: JournalDomainItemTarget,
    private readonly input: JournalForkPreparationInput,
    private readonly end: number
  ) {}

  next(budget: () => boolean, remaining: () => number, account: (bytes: number) => void): boolean {
    const drainEdges = () => {
      while (this.edges && budget()) {
        const edge = this.edges.next()
        if (edge.done) {
          this.edges = undefined
        } else {
          this.db.prepare('INSERT OR IGNORE INTO temp.fork_edges VALUES(?,?)').run(...edge.value)
          account(journalForkRowBytes(edge.value[0]) + journalForkRowBytes(edge.value[1]))
        }
      }
    }
    drainEdges()
    if (!budget()) {
      return false
    }
    const prefix = [this.target.sessionId, this.target.epoch] as const
    const selection = `FROM temp.fork_headers header
      WHERE header.rank>? AND (header.rank<? OR EXISTS(SELECT 1 FROM temp.fork_kept WHERE member=header.member))
      ORDER BY header.rank LIMIT ?`
    let states: ReturnType<typeof readJournalDomainStopStates> | undefined
    let exhausted = true
    for (const row of this.db
      .prepare(`SELECT header.rank,header.item_id,header.provider_key,
      item.wire_version,CASE WHEN item.wire_version=${AGENT_SESSION_ITEM_WIRE_VERSION}
        AND item.original_stop_note_json IS NOT NULL THEN item.wire_json END AS wire_json,item.payload_json,
        item.output_blob,item.item_owner_json
      FROM temp.fork_headers header LEFT JOIN journal_items item
        ON item.session_id=?3 AND item.epoch=?4 AND item.item_id=header.item_id
      WHERE header.rank>?1 AND (header.rank<?2 OR EXISTS(SELECT 1 FROM temp.fork_kept WHERE member=header.member))
      ORDER BY header.rank LIMIT ?5`)
      .iterate(this.after, this.end, ...prefix, remaining())) {
      if (typeof row.payload_json !== 'string') {
        throw new Error('agent_session_fork:missing-source')
      }
      if (
        row.wire_version !== AGENT_SESSION_ITEM_WIRE_VERSION &&
        row.wire_version !== JOURNAL_COMPRESSED_WIRE_VERSION &&
        !states
      ) {
        const ids = this.db
          .prepare(`SELECT header.item_id ${selection}`)
          .all(this.after, this.end, remaining())
          .map((candidate) => String(candidate.item_id))
        states = readJournalDomainStopStates(this.db, this.target, ids)
      }
      const { item, payload: original } = readJournalDomainDisplayedRow(
        this.db,
        this.target,
        row,
        states
      )
      const identity = parseAgentJournalItemKey(String(row.provider_key))
      if (!identity || item.itemId !== row.item_id) {
        throw new Error('agent_session_fork:missing-identity')
      }
      const move = this.input.source.capability === 'move'
      let payload = original
      if (move) {
        const body = item.body
        if (body.kind === 'status' && body.forkedFrom) {
          this.after = Number(row.rank)
          account(journalForkRowBytes(original))
          if (!budget()) {
            return false
          }
          continue
        }
        const goal = body.kind === 'status' && body.threadGoal
        if (goal && goal.state === 'set' && goal.goal.status === 'active') {
          goal.goal.status = 'paused'
          payload = JSON.stringify(item)
        } else if (omitForkPresentation(body) && !goal) {
          throw new Error('chat_move_busy')
        }
        // Aliases stay behind, so a link takes the name of a row that comes along, or stays as it is.
        let renamed = false
        const header = this.db.prepare('SELECT 1 FROM temp.fork_headers WHERE item_id=?')
        const link = (id: string) => {
          this.keptName ??= journalCanonicalItemId(this.db, prefix)
          const name = this.keptName(id)
          const kept = name === id || header.get(name) ? name : id
          renamed ||= kept !== id
          return kept
        }
        const linked = {
          ...item,
          body: mapBodyLinks(body, link),
          ...(item.turnScope?.kind === 'turn'
            ? { turnScope: { ...item.turnScope, turnItemId: link(item.turnScope.turnItemId) } }
            : {})
        }
        if (renamed) {
          payload = JSON.stringify(linked)
        }
      }
      const mapped = agentJournalItemKey(
        identity.provider === 'codex' &&
          identity.threadId === this.input.sourceThreadId &&
          this.input.childThreadId
          ? { ...identity, threadId: this.input.childThreadId }
          : this.input.vibeMapping &&
              identity.provider === 'legacy' &&
              identity.agent === 'mistral-vibe'
            ? { ...identity, sessionId: this.input.vibeMapping.target }
            : identity
      )
      const bodyBytes =
        Buffer.byteLength(payload) - Buffer.byteLength(JSON.stringify({ ...item, body: null })) + 4
      const lifecycle = Number(readAgentJournalTurn(item.body) !== null)
      const turnScope = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null
      this.db
        .prepare(
          `INSERT INTO temp.fork_bodies(rank,item_id,payload,mapped,body_bytes,lifecycle,turn_scope_id) VALUES(?,?,?,?,?,?,?)`
        )
        .run(row.rank, item.itemId, payload, mapped, bodyBytes, lifecycle, turnScope)
      this.edges = move ? undefined : forkDependencies(item)
      if (!move && omitForkPresentation(item.body)) {
        this.db.prepare('INSERT OR IGNORE INTO temp.fork_omitted(id) VALUES(?)').run(item.itemId)
      }
      this.after = Number(row.rank)
      // The staged body is the restored text, not the row's stored form.
      account(journalForkRowBytes({ ...row, payload_json: payload, output_blob: null }))
      drainEdges()
      if (!budget()) {
        exhausted = false
        break
      }
    }
    return exhausted
  }
}
