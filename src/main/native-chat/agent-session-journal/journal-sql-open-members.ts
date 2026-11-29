import type Database from '../../sqlite/sync-database'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import { agentSessionRefusalError } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { JournalSqlStoredRecords } from './journal-sql-database-read'
import type { JournalSqlCommitResponse } from './journal-sql-write-request'
import type { JournalWriterStoreResult } from './journal-writer-effects'

export type JournalOpenMemberChanges = {
  recordIds: string[]
  tabs?: [id: string, open: boolean][]
  reset?: readonly string[]
}

export type JournalOpenMemberDelta = [id: string, member: number | null]

const owners = new WeakMap<Database.Database, JournalSqlOpenMembers>()

export function journalSqlOpenMemberIsCurrent(db: Database.Database, id: string, member: number) {
  return typeof member === 'number' && owners.get(db)?.get(id) === member
}

export function assertJournalSqlOpenMember(db: Database.Database, id: string, member: number): void {
  if (!journalSqlOpenMemberIsCurrent(db, id, member)) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'continuationSuperseded'
    })
  }
}

/** Each transaction stages only its touched keys. A net-open transaction retains its identity. */
export class JournalSqlOpenMembers {
  private nextIdentity = 0
  private rawTabs = new Set<string>()
  private readonly members = new Map<string, number>()
  private readonly tabChanges = new Map<string, boolean>()
  private nextTabs?: Set<string>
  private readonly pending = new Map<
    string,
    { identity: number | null; result?: JournalWriterStoreResult }
  >()
  private installation?: JournalSqlStoredRecords

  constructor(private readonly db: Database.Database) {
    owners.set(db, this)
  }

  get(id: string): number | undefined {
    const staged = this.pending.get(id)
    return staged ? (staged.identity ?? undefined) : this.members.get(id)
  }

  stage(response: JournalSqlCommitResponse, legacyIds?: readonly string[]): void {
    if (response.type === 'maintenance') {
      const { result } = response
      if (result && typeof result === 'object' && 'kind' in result && result.kind === 'records') {
        const records = result.records
        const ids = records.sessionTabs
          ? [...records.sessionTabs.map(([, id]) => id), ...(records.backgroundSessions?.ids ?? [])]
          : (legacyIds ?? [])
        this.installation = records
        this.resetTabs(ids)
        return
      }
    }
    const effects =
      response.type === 'committed'
        ? response.commit.effects
        : response.type === 'effects'
          ? response.results
          : []
    for (const result of effects) {
      if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'store') {
        continue
      }
      const changes = result.membership
      delete result.membership
      if (!changes) {
        continue
      }
      if (changes.reset) {
        this.resetTabs(changes.reset, result)
      }
      for (const [id, open] of changes.tabs ?? []) {
        this.tabChanges.set(id, open)
        this.refresh(id, result)
      }
      for (const id of changes.recordIds) {
        this.refresh(id, result)
      }
    }
  }

  commit(): void {
    if (this.nextTabs) {
      this.rawTabs = this.nextTabs
    }
    for (const [id, open] of this.tabChanges) {
      if (open) {
        this.rawTabs.add(id)
      } else {
        this.rawTabs.delete(id)
      }
    }
    for (const [id, { identity, result }] of this.pending) {
      const old = this.members.get(id) ?? null
      if (identity === old) {
        continue
      }
      if (identity === null) {
        this.members.delete(id)
      } else {
        this.members.set(id, identity)
      }
      if (result) {
        const delta = (result.openMembers ??= [])
        delta.push([id, identity])
      }
    }
    if (this.installation) {
      this.installation.openMembers = [...this.members]
    }
    this.rollback()
  }

  rollback(): void {
    this.nextTabs = undefined
    this.installation = undefined
    this.tabChanges.clear()
    this.pending.clear()
  }

  private resetTabs(ids: readonly string[], result?: JournalWriterStoreResult): void {
    const previous = this.nextTabs ?? this.rawTabs
    const touched = new Set([...previous, ...this.tabChanges.keys(), ...ids])
    this.nextTabs = new Set(ids)
    this.tabChanges.clear()
    for (const id of touched) {
      this.refresh(id, result)
    }
  }

  private refresh(id: string, result?: JournalWriterStoreResult): void {
    const open = this.tabChanges.get(id) ?? (this.nextTabs ?? this.rawTabs).has(id)
    const prior = this.pending.get(id)
    const readable = open && this.readableRecord(id)
    const identity = readable
      ? (this.members.get(id) ?? prior?.identity ?? ++this.nextIdentity)
      : null
    if (prior || identity !== (this.members.get(id) ?? null)) {
      this.pending.set(id, { identity, result })
    }
  }

  private readableRecord(id: string): boolean {
    if (this.installation) {
      return this.installation.records.has(id)
    }
    const row = this.db
      .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
      .get(id)
    if (typeof row?.record_json !== 'string') {
      return false
    }
    try {
      return isReadableAgentSessionStoreRecord(id, JSON.parse(row.record_json))
    } catch (error) {
      if (error instanceof SyntaxError) {
        return false
      }
      throw error
    }
  }
}
