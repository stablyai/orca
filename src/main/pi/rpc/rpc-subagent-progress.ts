// pi-subagents publishes its background runs to RPC hosts as one bounded JSON widget line.
// Draw each run's progress as its own rows so its subagent view shows live work, never "No steps yet".

import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentChildWorkOutcome } from '../../../shared/agent-status/child-work/agent-status-child-work'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  boundSnapshotText,
  MAX_SNAPSHOT_RUNS,
  readSnapshotRuns,
  SNAPSHOT_STATE_WORDS,
  TERMINAL_SNAPSHOT_STATES,
  type SnapshotLane
} from './rpc-subagent-snapshot'

export const PI_SUBAGENT_ASYNC_WIDGET_KEY = 'subagent-async'
const MAX_REPORTS_PER_RUN = 32
const MAX_SETTLED_RUNS = 256

const OUTCOME_WORDS: Record<AgentChildWorkOutcome, string> = {
  succeeded: 'Completed',
  failed: 'Failed',
  cancelled: 'Stopped',
  unknown: 'Ended'
}

type TrackedRun = {
  lanes: Map<string, { lane: SnapshotLane; prefix: string | undefined }>
  reports: Map<string, string>
  reportCount: number
  operation: string
  model?: string
}

export type PiRpcSubagentProgressDeps = {
  apply: (events: ProviderTimelineEvent[]) => void
  deliver: (evidence: AgentChildWorkEvidence[]) => void
  /** Only children this session's roster lists as live get rows: other runs in the snapshot are not
   *  ours, and one that left the roster has ended, however long ago its settlement was forgotten. */
  isLive: (id: string) => boolean
  spawnCallOf: (id: string) => string | undefined
}

export class PiRpcSubagentProgress {
  private readonly runs = new Map<string, TrackedRun>()
  private readonly settled = new Set<string>()
  /** Runs drawn as "Ended" because they left the roster before saying how; the roster's late report refines them. */
  private readonly unclear = new Map<string, TrackedRun>()

  constructor(private readonly deps: PiRpcSubagentProgressDeps) {}

  /** Consumes the run widget before decoration is dropped; false for every other frame. */
  receive(frame: JsonlRpcRecord): boolean {
    if (frame.method !== 'setWidget' || frame.widgetKey !== PI_SUBAGENT_ASYNC_WIDGET_KEY) {
      return false
    }
    const runs = readSnapshotRuns(frame.widgetLines)
    const events: ProviderTimelineEvent[] = []
    const evidence: AgentChildWorkEvidence[] = []
    const observedAt = Date.now()
    for (const run of runs ?? []) {
      if (this.settled.has(run.id) || !this.deps.isLive(run.id)) {
        continue
      }
      this.observe(run.id, run.lanes, observedAt, events, evidence)
    }
    this.flush(events, evidence)
    return true
  }

  /** The roster's ending reaches runs the widget dropped before saying how they ended. */
  settle(evidence: readonly AgentChildWorkEvidence[]): void {
    const endings = new Map<string, AgentChildWorkOutcome>()
    for (const edge of evidence) {
      if (edge.type === 'ended') {
        endings.set(edge.handle.id, edge.outcome)
      } else if (edge.type === 'session-ended') {
        for (const id of this.runs.keys()) {
          endings.set(id, 'unknown')
        }
      }
    }
    const events: ProviderTimelineEvent[] = []
    for (const [id, outcome] of endings) {
      const run = this.runs.get(id)
      if (run) {
        this.finish(id, run, OUTCOME_WORDS[outcome], events)
        if (outcome === 'unknown') {
          this.rememberUnclear(id, run)
        }
        continue
      }
      const unclear = this.unclear.get(id)
      if (unclear && outcome !== 'unknown') {
        // Settled rows take updates, not a second close.
        this.unclear.delete(id)
        this.endRows(id, unclear, OUTCOME_WORDS[outcome], 'item.update', events)
      }
      // Ended before its first snapshot: a late one must not draw it as live.
      this.markSettled(id)
    }
    this.flush(events, [])
  }

  private observe(
    id: string,
    lanes: readonly SnapshotLane[],
    observedAt: number,
    events: ProviderTimelineEvent[],
    evidence: AgentChildWorkEvidence[]
  ): void {
    let run = this.runs.get(id)
    if (!run) {
      if (this.runs.size >= MAX_SNAPSHOT_RUNS) {
        return
      }
      run = { lanes: new Map(), reports: new Map(), reportCount: 0, operation: '' }
      this.runs.set(id, run)
    }
    const prefixed = lanes.length > 1
    for (const [index, lane] of lanes.entries()) {
      const prefix = prefixed ? (lane.label ?? `Step ${index + 1}`) : undefined
      const held = run.lanes.get(lane.key)
      run.lanes.set(lane.key, { lane, prefix })
      const text = laneText(lane, prefix)
      if (!held || laneText(held.lane, held.prefix) !== text) {
        events.push(this.row(id, lane.key, text, lane.state === 'failed' ? 'error' : undefined))
      }
      const said = run.reports.get(lane.key)
      if (lane.progress && lane.progress !== said && run.reportCount < MAX_REPORTS_PER_RUN) {
        run.reports.set(lane.key, lane.progress)
        run.reportCount += 1
        events.push({
          ...this.row(
            id,
            `${lane.key}:report:${run.reportCount}`,
            withPrefix(prefix, lane.progress)
          ),
          type: 'item.close'
        })
      }
    }
    const running = lanes.find((lane) => lane.state === 'running' && lane.tool)
    const operation = running?.tool ?? ''
    const model = lanes.find((lane) => lane.model)?.model
    if (operation !== run.operation || (model && model !== run.model)) {
      run.operation = operation
      run.model = model ?? run.model
      evidence.push({
        type: 'operation',
        observedAt,
        childId: id,
        operation: operation ? { toolName: operation, basis: 'open', observedAt } : null,
        ...(run.model ? { model: run.model } : {})
      })
    }
    if (lanes.length > 0 && lanes.every((lane) => TERMINAL_SNAPSHOT_STATES.has(lane.state))) {
      this.finish(id, run, null, events)
    }
  }

  /** Rewrites every lane still reading as live with how the run ended, then stops tracking it. */
  private finish(
    id: string,
    run: TrackedRun,
    ending: string | null,
    events: ProviderTimelineEvent[]
  ): void {
    this.endRows(id, run, ending ?? OUTCOME_WORDS.unknown, 'item.close', events)
    this.runs.delete(id)
    this.markSettled(id)
  }

  private endRows(
    id: string,
    run: TrackedRun,
    ending: string,
    type: 'item.update' | 'item.close',
    events: ProviderTimelineEvent[]
  ): void {
    for (const [key, { lane, prefix }] of run.lanes) {
      const terminal = TERMINAL_SNAPSHOT_STATES.has(lane.state)
      // A lane that reported its own ending keeps it; refining only rewrites the ones we guessed.
      if (terminal && type === 'item.update') {
        continue
      }
      const text = terminal ? laneText(lane, prefix) : laneText(lane, prefix, ending)
      const failed = lane.state === 'failed' || (!terminal && ending === OUTCOME_WORDS.failed)
      events.push({ ...this.row(id, key, text, failed ? 'error' : undefined), type })
    }
  }

  private rememberUnclear(id: string, run: TrackedRun): void {
    this.unclear.set(id, run)
    if (this.unclear.size > MAX_SETTLED_RUNS) {
      this.unclear.delete(this.unclear.keys().next().value!)
    }
  }

  private markSettled(id: string): void {
    this.settled.add(id)
    if (this.settled.size > MAX_SETTLED_RUNS) {
      this.settled.delete(this.settled.values().next().value!)
    }
  }

  private row(
    id: string,
    key: string,
    text: string,
    tone?: 'error'
  ): Extract<ProviderTimelineEvent, { type: 'item.update' }> {
    const spawnCallId = this.deps.spawnCallOf(id)
    return {
      type: 'item.update',
      item: `pi-subagent-progress:${id}:${key}`,
      body: { kind: 'status', text, ...(tone ? { tone } : {}) },
      producer: {
        agentId: id,
        producerKind: 'agent',
        ...(spawnCallId ? { providerParentRef: spawnCallId } : {})
      },
      // A background run outlives the turn that started it.
      join: { scope: AGENT_JOURNAL_THREAD_SCOPE }
    }
  }

  private flush(events: ProviderTimelineEvent[], evidence: AgentChildWorkEvidence[]): void {
    if (events.length > 0) {
      this.deps.apply(events)
    }
    if (evidence.length > 0) {
      this.deps.deliver(evidence)
    }
  }
}

function laneText(lane: SnapshotLane, prefix: string | undefined, ending?: string): string {
  const live = ending === undefined && lane.state === 'running' && lane.tool
  const parts = [ending ?? (live ? `Running ${lane.tool}` : SNAPSHOT_STATE_WORDS[lane.state])]
  if (lane.turns) {
    parts.push(`${lane.turns} ${lane.turns === 1 ? 'turn' : 'turns'}`)
  }
  if (lane.tools) {
    parts.push(`${lane.tools} ${lane.tools === 1 ? 'tool call' : 'tool calls'}`)
  }
  return withPrefix(prefix, parts.join(' · '))
}

function withPrefix(prefix: string | undefined, text: string): string {
  return boundSnapshotText(prefix ? `${prefix}: ${text}` : text)
}
