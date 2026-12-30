import { readMissingClaudeSubagentLabel } from './claude-subagent-label-reads'
import {
  claudeSubagentTranscriptPath,
  isLocalClaudeTranscriptPath
} from './claude-subagent-transcript-path'
import { AgentTranscriptPollScheduler } from '../../../transcripts/agent-transcript-poll-scheduler'
import {
  claudeRosterHasRuntimeWorkingSubagent,
  stopClaudeSubagent
} from '../lifecycle/claude-subagent-roster'
import {
  claudeIdlePaneAwaitsShellEnd,
  retireEndedClaudeShells
} from '../background-tasks/claude-ended-shell-notices'
import { stopOwingClaudeAgentTaskNotification } from '../background-tasks/claude-owed-task-notifications'
import type { HookListenerState } from '../../../listener-state'
import type { ParsedAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload as HookRow } from '../../../listener-event'
import {
  buildClaudeCachedLeadStatusPayload,
  normalizeClaudeSubagentLifecycleEvent
} from '../lifecycle/claude-lifecycle-events'
import { clearClaudePendingWaitForAgent } from '../lifecycle/claude-roster-state'
import { claudeRowHasUnlistedLiveWork } from '../lifecycle/claude-pane-hold-evidence'
import {
  createClaudeTranscriptCursor,
  claudeTranscriptSize,
  clearClaudeTranscriptCursor,
  readClaudeTranscriptChunk,
  skipClaudeTranscriptHistory,
  type ClaudeTranscriptCursor
} from './claude-transcript-cursor'
import {
  applyClaudeHelperEvidence,
  applyClaudeChildPrompt,
  createClaudeHelperEvidence,
  type ClaudeChildTranscript,
  type ClaudeHelperTranscriptEvidence
} from './claude-helper-transcript-evidence'

type Observation = ClaudeHelperTranscriptEvidence & {
  paneKey: string
  sessionId: string
  launchToken?: string
  parent: ClaudeTranscriptCursor
  /** Transcript size when the current wait began; the first read must not start past it. */
  sizeAtWait?: Promise<number>
  children: Map<string, ClaudeChildTranscript>
  /** Whether the last poll could read the lead transcript; undefined before the first one. */
  readable?: boolean
  anchor?: HookRow
  pending?: Promise<void>
}
type Host = {
  current: (paneKey: string) => HookRow | undefined
  publish: (event: HookRow) => void
  listening: () => boolean
  /** The answer of `watchesShellEnd` may have changed for this pane. */
  readabilityChanged?: (paneKey: string) => void
  /** A caught-up read found the lead still waiting on its shells: current evidence, not a new hook. */
  stillAwaitingShells?: (row: HookRow) => void
}

/** Cursor/evidence lifetime belongs to the execution host; status remains in its existing store. */
export class ClaudeHelperKillPoller {
  private readonly observations = new Map<string, Observation>()
  private readonly scheduler: AgentTranscriptPollScheduler<Observation>

  constructor(
    private readonly state: HookListenerState,
    private readonly host: Host,
    private readonly readChunk = readClaudeTranscriptChunk
  ) {
    this.scheduler = new AgentTranscriptPollScheduler(1_000, (paneKey, entry) => {
      // The scheduler's synchronous callback must retain the entry across asynchronous file reads.
      this.arm(entry)
      void this.poll(paneKey)
    })
  }

  schedule(row: HookRow, receivedAt = Date.now()): void {
    if (
      row.payload.agentType !== 'claude' ||
      row.connectionId !== null ||
      row.providerSessionOnly ||
      row.structuredHost
    ) {
      return
    }
    const path = row.providerSession?.transcriptPath
    const sessionId = row.providerSession?.id
    if (!path || !sessionId || !isLocalClaudeTranscriptPath(path)) {
      return
    }
    let entry = this.observations.get(row.paneKey)
    if (!entry || !this.owns(entry, row) || row.payload.sessionBoundary) {
      this.clear(row.paneKey)
      entry = {
        paneKey: row.paneKey,
        sessionId,
        launchToken: row.launchToken,
        ...createClaudeHelperEvidence(Math.min(receivedAt, Date.now())),
        parent: createClaudeTranscriptCursor(path),
        children: new Map()
      }
      this.observations.set(row.paneKey, entry)
    }
    this.arm(entry)
    const { state, host } = this
    readMissingClaudeSubagentLabel({ state, entry, host, row: () => this.current(entry) }, row)
  }

  /** Whether this poller reads the end of the shell the row's idle lead waits on. */
  watchesShellEnd(row: HookRow): boolean {
    const entry = this.observations.get(row.paneKey)
    return (
      entry?.readable === true &&
      this.owns(entry, row) &&
      this.host.listening() &&
      claudeIdlePaneAwaitsShellEnd(this.state, row.paneKey)
    )
  }

  resume(paneKey: string): void {
    const entry = this.observations.get(paneKey)
    if (entry) {
      this.arm(entry)
    }
  }

  activate(): void {
    for (const entry of this.observations.values()) {
      this.arm(entry)
    }
  }

  move(from: string, to: string, before?: HookRow, after?: HookRow): void {
    if (from === to) {
      return
    }
    this.clear(to)
    const entry = this.observations.get(from)
    if (entry) {
      this.observations.delete(from)
      entry.paneKey = to
      entry.anchor = before && entry.anchor === before ? after : undefined
      this.observations.set(to, entry)
      this.scheduler.move(from, to)
    }
  }

  clear(paneKey: string): void {
    this.scheduler.clear(paneKey)
    const entry = this.observations.get(paneKey)
    if (entry) {
      clearClaudeTranscriptCursor(entry.parent)
      for (const child of entry.children.values()) {
        clearClaudeTranscriptCursor(child.cursor)
      }
    }
    this.observations.delete(paneKey)
  }

  clearAll(): void {
    this.scheduler.clearAll()
    for (const paneKey of this.observations.keys()) {
      this.clear(paneKey)
    }
  }

  poll(paneKey: string): Promise<void> {
    const entry = this.observations.get(paneKey)
    if (!entry) {
      return Promise.resolve()
    }
    entry.pending ??= this.read(entry).finally(() => {
      entry.pending = undefined
      entry.anchor = undefined
      if (this.observations.get(entry.paneKey) === entry) {
        this.arm(entry)
      }
    })
    return entry.pending
  }

  private owns(entry: Observation, row: HookRow): boolean {
    return (
      row.payload.agentType === 'claude' &&
      row.connectionId === null &&
      row.providerSession?.id === entry.sessionId &&
      row.providerSession.transcriptPath === entry.parent.path &&
      row.launchToken === entry.launchToken
    )
  }

  private current(entry: Observation): HookRow | undefined {
    const row = this.host.current(entry.paneKey)
    if (!this.host.listening() || this.observations.get(entry.paneKey) !== entry) {
      return undefined
    }
    return row && this.owns(entry, row) ? row : undefined
  }

  private arm(entry: Observation): void {
    const { paneKey } = entry
    const roster = this.state.claudeSubagentRosterByPaneKey.get(paneKey)
    const awaited =
      claudeRosterHasRuntimeWorkingSubagent(roster) ||
      claudeIdlePaneAwaitsShellEnd(this.state, paneKey)
    if (awaited && this.current(entry)) {
      entry.sizeAtWait ??= claudeTranscriptSize(entry.parent.path)
      this.scheduler.schedule(paneKey, entry, entry.parent.path)
    } else {
      entry.sizeAtWait = undefined
      this.scheduler.clear(paneKey)
    }
  }

  private noteReadable(entry: Observation, readable: boolean): void {
    if (entry.readable === readable) {
      return
    }
    entry.readable = readable
    const anchored = this.current(entry) === entry.anchor
    this.host.readabilityChanged?.(entry.paneKey)
    if (anchored) {
      // The host may restate the row; that is no newer hook, so this poll still applies.
      entry.anchor = this.current(entry)
    }
  }

  private async read(entry: Observation): Promise<void> {
    entry.anchor = this.current(entry)
    if (!entry.anchor) {
      return
    }
    const current = () => this.current(entry) !== undefined
    const awaitsAgents = Boolean(this.state.claudeSubagentRosterByPaneKey.get(entry.paneKey)?.size)
    // Kills and stops count only after observation began, so older history needs no parse.
    await skipClaudeTranscriptHistory(
      entry.parent,
      awaitsAgents
        ? await (entry.sizeAtWait ??= claudeTranscriptSize(entry.parent.path))
        : undefined
    )
    const parent = await this.readChunk(entry.parent, undefined, {
      current,
      reset: () => {
        Object.assign(entry, createClaudeHelperEvidence(entry.observedAt))
        for (const child of entry.children.values()) {
          clearClaudeTranscriptCursor(child.cursor)
        }
        entry.children.clear()
      },
      consume: (record, progress) => applyClaudeHelperEvidence(entry, record, current, progress)
    })
    if (!this.current(entry)) {
      return
    }
    this.noteReadable(entry, parent !== undefined)
    if (!parent?.caughtUp) {
      return
    }
    const roster = this.state.claudeSubagentRosterByPaneKey.get(entry.paneKey)
    const killedAt = entry.killedAt
    const ended: string[] = []
    // Most polls see no agents_killed record, so the roster walk is skipped.
    if (killedAt !== undefined && roster) {
      for (const [id, tracked] of roster) {
        if (tracked.state !== 'working' || tracked.restoredFromSnapshot) {
          continue
        }
        const childPath = claudeSubagentTranscriptPath(entry.parent.path, id)
        if (!childPath) {
          continue
        }
        let child = entry.children.get(id)
        if (!child) {
          child = { cursor: createClaudeTranscriptCursor(childPath) }
          entry.children.set(id, child)
        }
        const result = await this.readChunk(child.cursor, undefined, {
          current,
          reset: () => {
            child.promptedAt = undefined
          },
          consume: (record, progress) => applyClaudeChildPrompt(child, record, current, progress)
        })
        if (!this.current(entry)) {
          return
        }
        if (!result?.caughtUp || child.promptedAt === undefined) {
          continue
        }
        const generation = Math.max(child.promptedAt, entry.resumedAt.get(id) ?? 0)
        if (generation <= killedAt) {
          ended.push(id)
        }
      }
    }
    const anchor = this.current(entry)
    if (!anchor || anchor !== entry.anchor) {
      return
    }
    const { paneKey } = entry
    const stopped: string[] = []
    for (const [id, at] of entry.stoppedAt) {
      const tracked = roster?.get(id)
      // Only a run this runtime saw start (a restart replays old stops); transcript and hook
      // times share this host's clock, and a later SubagentStart is a resumed run.
      if (
        tracked?.state === 'working' &&
        tracked.runStartedAt !== undefined &&
        at > tracked.runStartedAt &&
        !ended.includes(id)
      ) {
        stopped.push(id)
      }
    }
    // Every notice is applied or dropped now; keeping one would retire a revived row again.
    entry.stoppedAt.clear()
    const shellsEnded = retireEndedClaudeShells(this.state, paneKey, entry.endedTasks)
    if (!stopped.length && !ended.length && !shellsEnded) {
      if (claudeIdlePaneAwaitsShellEnd(this.state, paneKey)) {
        this.host.stillAwaitingShells?.(anchor)
      }
      return
    }
    // A newer hook can replace the row while I/O waits; retire only its still-present generation.
    const waitOwner = this.state.claudeLeadStateByPaneKey.get(paneKey)?.waitingAgentId
    let payload: ParsedAgentStatusPayload | null = shellsEnded
      ? buildClaudeCachedLeadStatusPayload(this.state, undefined, paneKey, {})
      : null
    for (const id of stopped) {
      // Stand in for the SubagentStop Claude skipped, so the stop owes its notification as usual.
      payload = normalizeClaudeSubagentLifecycleEvent(this.state, 'SubagentStop', paneKey, {
        agent_id: id,
        session_id: entry.sessionId
      })
    }
    if (ended.length && roster) {
      const tasks = this.state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
      for (const id of ended) {
        stopClaudeSubagent(roster, id)
        stopOwingClaudeAgentTaskNotification(tasks, id)
      }
      clearClaudePendingWaitForAgent(this.state, paneKey, (id) => ended.includes(id))
      if (!roster.size) {
        this.state.claudeSubagentRosterByPaneKey.delete(paneKey)
      }
      payload = buildClaudeCachedLeadStatusPayload(
        this.state,
        'SubagentStop',
        paneKey,
        {},
        {
          endedChildWork: true,
          endedRuntimeChildWork: true
        }
      )
    }
    if (!payload) {
      return
    }
    const retired = [...ended, ...stopped]
    this.host.publish({
      ...anchor,
      payload,
      hasExplicitPrompt: undefined,
      hookEventName: retired.length ? 'SubagentStop' : undefined,
      toolAgentId: waitOwner && retired.includes(waitOwner) ? waitOwner : retired[0],
      claudeRunningNonAgentTask: claudeRowHasUnlistedLiveWork(this.state, paneKey)
    })
  }
}
