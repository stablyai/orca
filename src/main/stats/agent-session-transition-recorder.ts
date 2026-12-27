// Hook transitions align desktop/dashboard/mobile stats; OSC titles miss hook-only agents and can mistake spinner TUIs for execution.

import type { StructuredHostStatus } from '../../shared/agent-hook-listener/listener-event'
import { isAgentTimeAccruing } from '../../shared/agent-status/lifecycle/agent-lead-status-fold'
import type { AgentStatusPayload } from '../../shared/agent-status/contracts/agent-status-types'
import { isOwnerFiled } from '../runtime/terminal/records/pty-audience'

export type AgentSessionStatusEvent = {
  paneKey: string
  worktreeId?: string
  connectionId: string | null
  structuredHost?: StructuredHostStatus
  /** Identity-only refresh (resume metadata); carries no turn-state transition. */
  providerSessionOnly?: boolean
  /** Relay cache replay rather than a live hook. */
  isReplay?: boolean
  /** Nonterminal state backed only by child state restored from disk. */
  restoredUnconfirmed?: true
  /** When the current combined state first appeared; preserved across same-state replays. */
  stateStartedAt: number
  /** When this event arrived; a replay restamps it. */
  receivedAt: number
  /** When this evidence was first observed; survives a replay. Absent means `receivedAt`. */
  evidenceObservedAt?: number
  /** The combined row state and its watch-loop mode: a settled main agent's background shell holds
   *  the row `working`, and the stats must not count it. */
  payload: Pick<AgentStatusPayload, 'state' | 'workingMode'>
}

/** Ordinary pane teardown, or a stamped batch clear for one dropped connection. */
export type AgentSessionClearEvent =
  | { paneKey: string }
  | { transient: true; connectionId: string; clearedAt: number }

export type AgentSessionSink = {
  onAgentStart(sessionKey: string, at: number, repoId?: string, worktreeId?: string): void
  onAgentStop(sessionKey: string, at: number): void
  /** Reopens a stopped session as one agent; `countedMs` of the time since `startAt` is already counted. */
  onAgentResume(sessionKey: string, startAt: number, countedMs: number): void
}

export type AgentSessionTransition = 'start' | 'stop' | 'none'

// Bound long-session pane churn; quit flush/clear paths cover any evicted unmatched stop.
export const AGENT_SESSION_MIRROR_LIMIT = 1000

type MirroredSession = {
  /** Whether the row last said an agent was executing (the main agent or live agent child work). */
  executing: boolean
  connectionId: string | null
  /** True while this recorder has an unmatched onAgentStart out to the sink. */
  open: boolean
  ownedWorkspace: string | undefined
  /** When the open or released session began, moved later by any time it spent released. */
  startedAt?: number
  /** Set while the host holds a still-working row without an agent. */
  releasedAt?: number
  /** Release this session resumed from, and how long that took. */
  resumed?: { releasedAt: number; gapMs: number }
}

/** Snapshots never count transitions. Only live evidence may open a session; any event may close one we opened, including completions missed while disconnected (#14610). Restored main-agent facts are historical too. */
export function classifyAgentSessionTransition(
  previous: Pick<MirroredSession, 'executing' | 'open'> | undefined,
  event: AgentSessionStatusEvent
): AgentSessionTransition {
  if (event.providerSessionOnly) {
    return 'none'
  }
  const executing = isAgentTimeAccruing(event.payload)
  if (previous && previous.executing === executing) {
    return 'none'
  }
  if (executing) {
    const live = event.isReplay !== true && event.restoredUnconfirmed !== true
    return live ? 'start' : 'none'
  }
  return previous?.open ? 'stop' : 'none'
}

/** Use this host's clocks: leaving working uses row state time; edges within working and first live rows after hydration use evidence time to exclude monitoring/history gaps. */
export function agentExecutionEdgeAt(event: AgentSessionStatusEvent): number {
  return event.payload.state === 'working'
    ? (event.evidenceObservedAt ?? event.receivedAt)
    : event.stateStartedAt
}

/** Mirror all accepted events, including non-counting replays, so live transitions compare against current hook truth. */
export class AgentSessionTransitionRecorder {
  private sessions = new Map<string, MirroredSession>()
  private readonly chatDrops = new Map<string, number>()
  private drainScheduled = false

  constructor(private readonly sink: AgentSessionSink) {}

  onStatus(event: AgentSessionStatusEvent): void {
    const accepted = isOwnerFiled(event.worktreeId) && !event.providerSessionOnly
    const ownedWorkspace =
      event.structuredHost === 'owned' && !event.isReplay && !event.restoredUnconfirmed
        ? event.worktreeId
        : undefined
    if (this.chatDrops.size > 0 && this.chatDrops.has(event.paneKey)) {
      if (
        accepted &&
        ownedWorkspace &&
        ownedWorkspace !== this.sessions.get(event.paneKey)?.ownedWorkspace &&
        isAgentTimeAccruing(event.payload)
      ) {
        this.chatDrops.delete(event.paneKey)
      } else {
        this.closeAndForget(event.paneKey, event.receivedAt)
      }
    }
    if (!accepted) {
      return
    }
    // A released chat can retain its last working row and journal clock after execution ends.
    if (event.structuredHost === 'held' && event.payload.state === 'working') {
      if (isAgentTimeAccruing(event.payload)) {
        this.release(event)
      } else {
        this.closeAndForget(event.paneKey, event.receivedAt)
      }
      return
    }
    const previous = this.sessions.get(event.paneKey)
    const transition = classifyAgentSessionTransition(previous, event)
    const executing = isAgentTimeAccruing(event.payload)
    if (transition === 'none' && previous?.executing === executing) {
      // Refresh recency without changing state so long-running panes are not evicted ahead of idle ones.
      this.touch(event.paneKey, { ...previous, ownedWorkspace, releasedAt: undefined })
      return
    }

    if (transition === 'start' && previous && this.resume(previous, event, ownedWorkspace)) {
      return
    }

    let open = previous?.open ?? false
    let startedAt = previous?.startedAt
    if (transition === 'start') {
      startedAt = agentExecutionEdgeAt(event)
      this.sink.onAgentStart(event.paneKey, startedAt, undefined, event.worktreeId)
      open = true
    } else if (transition === 'stop') {
      const at = agentExecutionEdgeAt(event)
      const resumed = previous?.resumed
      this.sink.onAgentStop(
        event.paneKey,
        resumed && at < resumed.releasedAt ? at + resumed.gapMs : at
      )
      open = false
    }

    this.touch(event.paneKey, {
      executing,
      connectionId: event.connectionId,
      ownedWorkspace,
      open,
      startedAt
    })
    this.evictOldest()
  }

  onChatDrop(paneKey: string): void {
    const session = this.sessions.get(paneKey)
    const at = Date.now()
    if (
      !session?.open ||
      !session.executing ||
      !session.ownedWorkspace ||
      this.chatDrops.has(paneKey)
    ) {
      this.closeAndForget(paneKey, at)
      return
    }
    // A workspace rekey forgets the old subject and publishes the same chat without yielding.
    this.chatDrops.set(paneKey, at)
    if (!this.drainScheduled) {
      this.drainScheduled = true
      queueMicrotask(() => {
        this.drainScheduled = false
        this.flushChatDrops()
      })
    }
  }

  flushChatDrops(): void {
    for (const [paneKey, at] of this.chatDrops) {
      this.closeAndForget(paneKey, at)
    }
  }

  onCleared(clear: AgentSessionClearEvent): void {
    if ('paneKey' in clear) {
      this.closeAndForget(clear.paneKey, Date.now())
      return
    }
    for (const [paneKey, session] of Array.from(this.sessions)) {
      if (session.connectionId === clear.connectionId) {
        this.closeAndForget(paneKey, clear.clearedAt)
      }
    }
  }

  get trackedPaneCount(): number {
    return this.sessions.size
  }

  private release({ paneKey, receivedAt }: AgentSessionStatusEvent): void {
    const session = this.sessions.get(paneKey)
    if (session?.open) {
      this.sink.onAgentStop(paneKey, receivedAt)
      this.touch(paneKey, { ...session, executing: false, open: false, releasedAt: receivedAt })
    } else if (session?.releasedAt === undefined) {
      this.sessions.delete(paneKey)
    }
  }

  /** Replacing a chat's agent (an account switch) releases a row that never stops working. */
  private resume(
    session: MirroredSession,
    event: AgentSessionStatusEvent,
    ownedWorkspace: string | undefined
  ): boolean {
    const { startedAt, releasedAt } = session
    if (startedAt === undefined || releasedAt === undefined) {
      return false
    }
    const gapMs = Math.max(0, event.receivedAt - releasedAt)
    this.sink.onAgentResume(event.paneKey, startedAt + gapMs, Math.max(0, releasedAt - startedAt))
    this.touch(event.paneKey, {
      executing: true,
      connectionId: event.connectionId,
      ownedWorkspace,
      open: true,
      startedAt: startedAt + gapMs,
      resumed: { releasedAt, gapMs }
    })
    return true
  }

  private closeAndForget(paneKey: string, at: number): void {
    const session = this.sessions.get(paneKey)
    if (!session) {
      return
    }
    this.sessions.delete(paneKey)
    const droppedAt = this.chatDrops.get(paneKey)
    if (droppedAt !== undefined) {
      this.chatDrops.delete(paneKey)
    }
    if (session.open) {
      this.sink.onAgentStop(paneKey, droppedAt ?? at)
    }
  }

  private touch(paneKey: string, session: MirroredSession): void {
    // Delete-then-set keeps Map iteration order least-recently-used first.
    this.sessions.delete(paneKey)
    this.sessions.set(paneKey, session)
  }

  private evictOldest(): void {
    while (this.sessions.size > AGENT_SESSION_MIRROR_LIMIT) {
      const oldest = this.sessions.keys().next()
      if (oldest.done) {
        return
      }
      this.closeAndForget(oldest.value, Date.now())
    }
  }
}
