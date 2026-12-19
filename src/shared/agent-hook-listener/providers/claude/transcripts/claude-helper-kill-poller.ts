import { posix, win32 } from 'node:path'
import { claudeSubagentTranscriptPath } from './claude-subagent-transcript-path'
import { AgentTranscriptPollScheduler } from '../../../transcripts/agent-transcript-poll-scheduler'
import {
  claudeRosterHasRuntimeWorkingSubagent,
  stopClaudeSubagent
} from '../lifecycle/claude-subagent-roster'
import {
  claudeHasOwedAgentTaskNotification,
  stopOwingClaudeAgentTaskNotification
} from '../background-tasks/claude-owed-task-notifications'
import {
  buildClaudeHandbackRestatement,
  settleClaudePeerHandbacks
} from './claude-peer-handback-settlement'
import type { HookListenerState } from '../../../listener-state'
import type { ParsedAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '../../../listener-event'
import {
  buildClaudeCachedLeadStatusPayload,
  normalizeClaudeSubagentLifecycleEvent
} from '../lifecycle/claude-lifecycle-events'
import { clearClaudePendingWaitForAgent } from '../lifecycle/claude-roster-state'
import { claudeRowHasUnlistedLiveWork } from '../lifecycle/claude-pane-hold-evidence'
import {
  createClaudeTranscriptCursor,
  clearClaudeTranscriptCursor,
  readClaudeTranscriptChunk,
  type ClaudeTranscriptCursor
} from './claude-transcript-cursor'
import {
  applyClaudeHelperEvidence,
  applyClaudeChildPrompt,
  type ClaudeChildTranscript,
  type ClaudeHelperTranscriptEvidence
} from './claude-helper-transcript-evidence'

type Observation = ClaudeHelperTranscriptEvidence & {
  sessionId: string
  launchToken?: string
  parent: ClaudeTranscriptCursor
  children: Map<string, ClaudeChildTranscript>
  pending?: Promise<void>
}
type Host = {
  current: (paneKey: string) => AgentHookEventPayload | undefined
  publish: (event: AgentHookEventPayload) => void
  listening: () => boolean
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
      if (this.observations.get(paneKey) !== entry) {
        return
      }
      // The scheduler's synchronous callback must retain the entry across asynchronous file reads.
      this.arm(paneKey, entry)
      void this.poll(paneKey)
    })
  }

  schedule(row: AgentHookEventPayload, receivedAt = Date.now()): void {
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
    if (!path || !sessionId || !localTranscriptPath(path)) {
      return
    }
    let entry = this.observations.get(row.paneKey)
    if (!entry || !this.owns(entry, row) || row.payload.sessionBoundary) {
      this.clear(row.paneKey)
      entry = {
        sessionId,
        launchToken: row.launchToken,
        observedAt: Math.min(receivedAt, Date.now()),
        resumedAt: new Map(),
        launches: new Map(),
        stoppedAt: new Map(),
        handedBackAt: new Map(),
        parent: createClaudeTranscriptCursor(path),
        children: new Map()
      }
      this.observations.set(row.paneKey, entry)
    }
    this.arm(row.paneKey, entry)
  }

  activate(): void {
    for (const [paneKey, entry] of this.observations) {
      this.arm(paneKey, entry)
    }
  }

  clear(paneKey: string): void {
    this.scheduler.clear(paneKey)
    const entry = this.observations.get(paneKey)
    if (entry) {
      clearCursors(entry, true)
    }
    this.observations.delete(paneKey)
  }

  clearAll(): void {
    this.scheduler.clearAll()
    for (const entry of this.observations.values()) {
      clearCursors(entry, true)
    }
    this.observations.clear()
  }

  poll(paneKey: string): Promise<void> {
    const entry = this.observations.get(paneKey)
    if (!entry) {
      return Promise.resolve()
    }
    if (entry.pending) {
      return entry.pending
    }
    entry.pending = this.read(paneKey, entry).finally(() => {
      entry.pending = undefined
      if (this.observations.get(paneKey) === entry) {
        this.arm(paneKey, entry)
      }
    })
    return entry.pending
  }

  private owns(entry: Observation, row: AgentHookEventPayload): boolean {
    return (
      row.payload.agentType === 'claude' &&
      row.connectionId === null &&
      row.providerSession?.id === entry.sessionId &&
      row.providerSession.transcriptPath === entry.parent.path &&
      row.launchToken === entry.launchToken
    )
  }

  private current(paneKey: string, entry: Observation): AgentHookEventPayload | undefined {
    const row = this.host.current(paneKey)
    return this.host.listening() &&
      this.observations.get(paneKey) === entry &&
      row &&
      this.owns(entry, row)
      ? row
      : undefined
  }

  private arm(paneKey: string, entry: Observation): void {
    const { state } = this
    const liveWork =
      claudeRosterHasRuntimeWorkingSubagent(state.claudeSubagentRosterByPaneKey.get(paneKey)) ||
      claudeHasOwedAgentTaskNotification(state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey))
    if (this.current(paneKey, entry) && liveWork) {
      this.scheduler.schedule(paneKey, entry, entry.parent.path)
    } else {
      this.scheduler.clear(paneKey)
    }
  }

  private async read(paneKey: string, entry: Observation): Promise<void> {
    const original = this.current(paneKey, entry)
    if (!original) {
      return
    }
    const { state } = this
    const current = () => this.current(paneKey, entry) !== undefined
    const parent = await this.readChunk(entry.parent, undefined, {
      current,
      reset: () => {
        entry.killedAt = undefined
        entry.resumedAt.clear()
        entry.launches.clear()
        entry.stoppedAt.clear()
        entry.handedBackAt.clear()
        clearCursors(entry, false)
      },
      consume: (record, progress) => applyClaudeHelperEvidence(entry, record, current, progress)
    })
    if (!parent?.caughtUp || !this.current(paneKey, entry)) {
      return
    }
    const roster = state.claudeSubagentRosterByPaneKey.get(paneKey)
    const killedAt = entry.killedAt
    const ended: string[] = []
    // Most polls see no agents_killed record, so the roster walk is skipped.
    if (roster && killedAt !== undefined) {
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
        if (!this.current(paneKey, entry)) {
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
    const anchor = this.current(paneKey, entry)
    if (!anchor || anchor !== original) {
      return
    }
    const stopped: string[] = []
    for (const [id, at] of roster ? entry.stoppedAt : []) {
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
    const handback = settleClaudePeerHandbacks(state, paneKey, entry.observedAt, entry.handedBackAt)
    if (!stopped.length && !ended.length) {
      const restated = buildClaudeHandbackRestatement(state, paneKey, anchor, handback)
      if (restated) {
        this.host.publish(restated)
      }
      return
    }
    // A newer hook can replace the row while I/O waits; retire only its still-present generation.
    const waitOwner = state.claudeLeadStateByPaneKey.get(paneKey)?.waitingAgentId
    let payload: ParsedAgentStatusPayload | null = null
    for (const id of stopped) {
      // Stand in for the SubagentStop Claude skipped, so the stop owes its notification as usual.
      payload = normalizeClaudeSubagentLifecycleEvent(state, 'SubagentStop', paneKey, {
        agent_id: id,
        session_id: entry.sessionId
      })
    }
    if (ended.length && roster) {
      const launched = state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
      for (const id of ended) {
        stopClaudeSubagent(roster, id)
        stopOwingClaudeAgentTaskNotification(launched, id)
      }
      clearClaudePendingWaitForAgent(state, paneKey, (id) => ended.includes(id))
      if (!roster.size) {
        state.claudeSubagentRosterByPaneKey.delete(paneKey)
      }
      payload = buildClaudeCachedLeadStatusPayload(state, 'SubagentStop', paneKey, {}, ENDED_CHILD)
    }
    if (!payload) {
      return
    }
    const retired = [...ended, ...stopped]
    this.host.publish({
      ...anchor,
      payload,
      hasExplicitPrompt: undefined,
      hookEventName: 'SubagentStop',
      toolAgentId: waitOwner && retired.includes(waitOwner) ? waitOwner : retired[0],
      claudeRunningNonAgentTask: claudeRowHasUnlistedLiveWork(state, paneKey)
    })
  }
}

const ENDED_CHILD = { endedChildWork: true, endedRuntimeChildWork: true }

function clearCursors(entry: Observation, includeParent: boolean): void {
  if (includeParent) {
    clearClaudeTranscriptCursor(entry.parent)
  }
  for (const child of entry.children.values()) {
    clearClaudeTranscriptCursor(child.cursor)
  }
  entry.children.clear()
}

function localTranscriptPath(path: string): boolean {
  return process.platform === 'win32'
    ? win32.isAbsolute(path) && !/^[\\/]/.test(path)
    : posix.isAbsolute(path)
}
