import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type {
  AgentChildWorkKind,
  AgentChildWorkOutcome
} from '../../../shared/agent-status/child-work/agent-status-child-work'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  isBoundedString,
  isRecord
} from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  AGENT_SUBAGENT_ID_MAX_LENGTH,
  normalizeAgentSubagentsField,
  type AgentSubagentSnapshot
} from '../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import {
  PI_CHILD_WORK_COMMAND_ID_PREFIX,
  PI_CHILD_WORK_ROSTER_MAX_BYTES,
  PI_CHILD_WORK_ROSTER_MAX_ENTRIES,
  PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY
} from '../managed-extensions/agent-status/agent-status-subagent-roster-source'

const OUTCOMES = new Map<unknown, AgentChildWorkOutcome>([
  ['completed', 'succeeded'],
  ['failed', 'failed'],
  ['aborted', 'cancelled']
])

export type PiRpcChildWorkChannel = {
  statusKey: string
  field: string
  kind: AgentChildWorkKind
  idPrefix: string
}

export const PI_RPC_SUBAGENTS_CHANNEL: PiRpcChildWorkChannel = {
  statusKey: PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY,
  field: 'subagents',
  kind: 'agent',
  idPrefix: ''
}

/** Any extension may list its background commands here; live commands hold the chat in Monitoring. */
export const PI_RPC_BACKGROUND_COMMANDS_CHANNEL: PiRpcChildWorkChannel = {
  statusKey: 'orca-background-commands',
  field: 'commands',
  kind: 'command',
  idPrefix: PI_CHILD_WORK_COMMAND_ID_PREFIX
}

const RESERVED_ID_PREFIXES = [PI_RPC_BACKGROUND_COMMANDS_CHANNEL.idPrefix]
/** Ids this session listed, so a child's settled rows still name their spawn call after it leaves the roster. */
const MAX_SEEN_IDS = 2 * PI_CHILD_WORK_ROSTER_MAX_ENTRIES

/** Turns one roster status line into child-work edges; a child that leaves the roster has ended. */
export class PiRpcChildWorkRoster {
  private live = new Set<string>()
  private readonly seen = new Map<string, { spawnCallId?: string }>()

  constructor(
    private readonly deliver: (evidence: AgentChildWorkEvidence[]) => void,
    private readonly channel: PiRpcChildWorkChannel
  ) {}

  /** Consumes the roster status line before decoration is dropped; false for every other frame. */
  receive(frame: JsonlRpcRecord): boolean {
    if (frame.method !== 'setStatus' || frame.statusKey !== this.channel.statusKey) {
      return false
    }
    const parsed = this.parseRoster(frame.statusText)
    if (!parsed.ok) {
      return true
    }
    const roster = parsed.roster
    const rows = new Map<string, AgentSubagentSnapshot>()
    for (const row of normalizeAgentSubagentsField(roster?.[this.channel.field]) ?? []) {
      if (
        !this.ownsId(row.id) ||
        (!rows.has(row.id) && rows.size >= PI_CHILD_WORK_ROSTER_MAX_ENTRIES)
      ) {
        continue
      }
      rows.set(row.id, row)
    }
    this.remember(rows, roster?.[this.channel.field])
    const observedAt = Date.now()
    const evidence: AgentChildWorkEvidence[] = [...rows.values()].map((row) => ({
      type: 'live',
      observedAt,
      // A reused id re-entering the roster is a new run, not late evidence for a settled one.
      ...(!this.live.has(row.id) ? { restart: true as const } : {}),
      child: {
        handle: { idKind: 'task_id', id: `${this.channel.idPrefix}${row.id}` },
        kind: this.channel.kind,
        residency: 'background',
        state: 'working',
        ...(row.agentType ? { agentType: row.agentType } : {}),
        ...(row.description ? { description: row.description } : {}),
        stoppable: false
      }
    }))
    const next = new Set(rows.keys())
    const endings = new Map<string, AgentChildWorkOutcome>(
      [...this.live].filter((id) => !next.has(id)).map((id) => [id, 'unknown'])
    )
    // A pruned child's own report can follow its unknown ending; the host refines it and ignores ids it never saw.
    if (isRecord(roster?.ended)) {
      let lateEndedCount = 0
      for (const [id, status] of Object.entries(roster.ended)) {
        if (!this.ownsId(id) || next.has(id)) {
          continue
        }
        if (endings.has(id)) {
          endings.set(id, OUTCOMES.get(status) ?? 'unknown')
          continue
        }
        if (lateEndedCount >= PI_CHILD_WORK_ROSTER_MAX_ENTRIES) {
          continue
        }
        endings.set(id, OUTCOMES.get(status) ?? 'unknown')
        lateEndedCount += 1
      }
    }
    for (const [id, outcome] of endings) {
      evidence.push({
        type: 'ended',
        observedAt,
        handle: { idKind: 'task_id', id: `${this.channel.idPrefix}${id}` },
        outcome
      })
    }
    this.live = next
    if (evidence.length > 0) {
      this.deliver(evidence)
    }
    return true
  }

  /** Whether this session's roster lists the child right now: only then may its progress draw it. */
  isLive(id: string): boolean {
    return this.live.has(id)
  }

  /** The parent's tool call that started the child, when its roster row named one. */
  spawnCallOf(id: string): string | undefined {
    return this.seen.get(id)?.spawnCallId
  }

  /** Wire ids currently live on this channel, for the daemon's detached idle stop. */
  liveIds(): string[] {
    return [...this.live]
  }

  /** Drop tracked live children; returns true when any were still open. */
  clear(): boolean {
    if (this.live.size === 0) {
      return false
    }
    this.live.clear()
    return true
  }

  /** The child exited: children it still listed can no longer report their ending. */
  end(): void {
    if (this.clear()) {
      this.deliver([{ type: 'session-ended', observedAt: Date.now() }])
    }
  }

  private remember(rows: ReadonlyMap<string, AgentSubagentSnapshot>, raw: unknown): void {
    const spawnCalls = new Map<string, string>()
    for (const row of Array.isArray(raw) ? raw : []) {
      if (
        isRecord(row) &&
        typeof row.id === 'string' &&
        rows.has(row.id) &&
        isBoundedString(row.spawnCallId, AGENT_SUBAGENT_ID_MAX_LENGTH)
      ) {
        spawnCalls.set(row.id, row.spawnCallId)
      }
    }
    for (const id of rows.keys()) {
      const spawnCallId =
        spawnCalls.get(id) ?? (this.live.has(id) ? this.seen.get(id)?.spawnCallId : undefined)
      this.seen.delete(id)
      this.seen.set(id, spawnCallId ? { spawnCallId } : {})
    }
    for (const id of this.seen.keys()) {
      if (this.seen.size <= MAX_SEEN_IDS) {
        break
      }
      if (!rows.has(id)) {
        this.seen.delete(id)
      }
    }
  }

  // An unprefixed channel must not claim ids in another channel's namespace or pass control chars.
  private ownsId(id: string): boolean {
    if (!isBoundedString(id, AGENT_SUBAGENT_ID_MAX_LENGTH)) {
      return false
    }
    return (
      this.channel.idPrefix !== '' || !RESERVED_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
    )
  }

  private parseRoster(
    raw: unknown
  ): { ok: true; roster: Record<string, unknown> | null } | { ok: false } {
    // Pi clears a status line by omitting statusText (or sending empty/null): every listed child ends.
    if (raw === undefined || raw === null || raw === '') {
      return { ok: true, roster: null }
    }
    if (
      typeof raw !== 'string' ||
      raw.length > PI_CHILD_WORK_ROSTER_MAX_BYTES ||
      Buffer.byteLength(raw, 'utf8') > PI_CHILD_WORK_ROSTER_MAX_BYTES
    ) {
      return { ok: false }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { ok: false }
    }
    if (!isRecord(parsed)) {
      return { ok: false }
    }
    const list = parsed[this.channel.field]
    if (list !== undefined && !Array.isArray(list)) {
      return { ok: false }
    }
    return { ok: true, roster: parsed }
  }
}
