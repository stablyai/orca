// Every chat record's workspace on the host, kept from the record store's own commits, so a bot's chats
// are found by its home without scanning every record. The one seam between bots and the record store's
// commit hooks (onRecordsChanged, conversationCount, recordStamp, lineageRevision): a store rewrite
// re-wires this file only.
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** A committed record and the workspace it was in and is in now (undefined: not there). */
export type RecordWorkspaceChange = {
  sessionId: string
  before: string | undefined
  after: string | undefined
  beforeBotId?: string
  afterBotId?: string
}

type Followed = {
  reader: AgentSessionRecordReader
  /** The store's own listener registration, the same function for as long as that store is open. */
  identity: unknown
  stop: () => void
  lineage: object | undefined
}

export class BotHomeRecords {
  private readonly workspaceOf = new Map<string, string>()
  private readonly idsByWorkspace = new Map<string, Set<string>>()
  private readonly botIdOf = new Map<string, string>()
  private readonly idsByBotId = new Map<string, Set<string>>()
  private followed: Followed | null = null

  constructor(
    private readonly onChanged: (
      changes: readonly RecordWorkspaceChange[],
      tabsChanged: boolean,
      lineageChanged: boolean
    ) => void
  ) {}

  /** Follows the reader's store: `same` when already followed, `seeded` when read whole now (the first
   *  store, or one opened again), `unfollowable` when the reader can't say its commits. */
  follow(reader: AgentSessionRecordReader | null): 'same' | 'seeded' | 'unfollowable' {
    const identity = reader?.onRecordsChanged
    if (!reader || !identity) {
      this.stop()
      return 'unfollowable'
    }
    if (this.followed?.identity === identity) {
      this.followed.reader = reader
      return 'same'
    }
    this.seed(reader)
    return 'seeded'
  }

  get following(): boolean {
    return this.followed !== null
  }

  /** Reads the store whole again, as on a store opened anew. */
  seed(reader: AgentSessionRecordReader): void {
    this.stop()
    this.workspaceOf.clear()
    this.idsByWorkspace.clear()
    this.botIdOf.clear()
    this.idsByBotId.clear()
    for (const record of reader.listRecords()) {
      this.track(record.sessionId, record.location.workspaceId, record.botId)
    }
    const stop = reader.onRecordsChanged!((ids, tabsChanged) =>
      this.recordsChanged(ids, tabsChanged)
    )
    this.followed = {
      reader,
      identity: reader.onRecordsChanged,
      stop,
      lineage: reader.lineageRevision?.()
    }
  }

  stop(): void {
    this.followed?.stop()
    this.followed = null
  }

  /** The record's row identity as stored now; a commit that writes it changes it. Undefined from a
   *  reader that can't say it, which the stamp check then never flags. */
  stampOf(reader: AgentSessionRecordReader, sessionId: string): object | undefined {
    return reader.recordStamp?.(sessionId)
  }

  /** Whether the reader can say row identities at all. */
  stamps(reader: AgentSessionRecordReader): boolean {
    return reader.recordStamp !== undefined
  }

  idsIn(workspaceId: string, botId?: string): ReadonlySet<string> {
    const inWorkspace = this.idsByWorkspace.get(workspaceId)
    const byBot = botId ? this.idsByBotId.get(botId) : undefined
    if (!byBot || byBot.size === 0) {
      return inWorkspace ?? new Set()
    }
    if (!inWorkspace || inWorkspace.size === 0) {
      return byBot
    }
    return new Set([...inWorkspace, ...byBot])
  }

  recordsIn(
    workspaceId: string,
    reader: AgentSessionRecordReader | null,
    botId?: string
  ): AgentSessionConversationView[] {
    if (!reader) {
      return []
    }
    if (!this.following) {
      // A reader that can't say its commits is read whole, as before the index.
      return reader.listRecords()
    }
    return [...this.idsIn(workspaceId, botId)].flatMap((id) => {
      const record = reader.getRecord(id)
      return record ? [record] : []
    })
  }

  workspaceOfSession(sessionId: string): string | undefined {
    return this.workspaceOf.get(sessionId)
  }

  botIdOfSession(sessionId: string): string | undefined {
    return this.botIdOf.get(sessionId)
  }

  /** O(1): what the store says that a commit went unheard, if anything (its record count, its lineage). */
  missed(reader: AgentSessionRecordReader): string | null {
    if (!this.followed) {
      return null
    }
    const count = reader.conversationCount?.()
    if (count !== undefined && count !== this.workspaceOf.size) {
      return 'record count'
    }
    if (reader.lineageRevision && reader.lineageRevision() !== this.followed.lineage) {
      return 'lineage'
    }
    return null
  }

  private track(sessionId: string, workspaceId: string | undefined, botId?: string): void {
    const before = this.workspaceOf.get(sessionId)
    if (before !== workspaceId) {
      if (before !== undefined) {
        this.idsByWorkspace.get(before)?.delete(sessionId)
        this.workspaceOf.delete(sessionId)
      }
      if (workspaceId !== undefined) {
        this.workspaceOf.set(sessionId, workspaceId)
        let ids = this.idsByWorkspace.get(workspaceId)
        if (!ids) {
          ids = new Set()
          this.idsByWorkspace.set(workspaceId, ids)
        }
        ids.add(sessionId)
      }
    }
    const beforeBot = this.botIdOf.get(sessionId)
    if (beforeBot !== botId) {
      if (beforeBot !== undefined) {
        this.idsByBotId.get(beforeBot)?.delete(sessionId)
        this.botIdOf.delete(sessionId)
      }
      if (botId !== undefined) {
        this.botIdOf.set(sessionId, botId)
        let ids = this.idsByBotId.get(botId)
        if (!ids) {
          ids = new Set()
          this.idsByBotId.set(botId, ids)
        }
        ids.add(sessionId)
      }
    }
  }

  private recordsChanged(ids: readonly string[], tabsChanged: boolean): void {
    const followed = this.followed
    if (!followed) {
      return
    }
    const nextLineage = followed.reader.lineageRevision?.()
    const lineageChanged = !followed.reader.lineageRevision || nextLineage !== followed.lineage
    followed.lineage = nextLineage
    const changes = ids.map((sessionId): RecordWorkspaceChange => {
      const before = this.workspaceOf.get(sessionId)
      const beforeBotId = this.botIdOf.get(sessionId)
      const record = followed.reader.getRecord(sessionId)
      const after = record?.location.workspaceId
      const afterBotId = record?.botId
      this.track(sessionId, after, afterBotId)
      return {
        sessionId,
        before,
        after,
        ...(beforeBotId ? { beforeBotId } : {}),
        ...(afterBotId ? { afterBotId } : {})
      }
    })
    this.onChanged(changes, tabsChanged, lineageChanged)
  }
}
