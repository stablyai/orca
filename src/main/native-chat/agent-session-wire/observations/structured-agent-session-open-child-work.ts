// Track provider-reported work even when display admission rejects its records.

import type { ReviewedCommand } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import {
  agentChildWorkFencesEqual,
  type AgentChildWorkKind
} from '#shared/agent-status/child-work/agent-status-child-work'
import type { AgentChildWorkReconcileOutcome } from '#shared/agent-status/child-work/agent-status-child-work-evidence-admission'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  isAgentChildWorkKind,
  isLiveChildWork
} from '../../../../shared/agent-status/child-work/agent-status-child-work-liveness'

const MAX_CLOSED_HISTORY_PER_SESSION = 1_024
const MAX_PREVIOUS_RUNS_PER_CHILD = 256

export type CapturedChildWorkStops = {
  coversAll?: () => boolean
  current: (handleId: string, reviewed?: ReviewedCommand) => boolean
  acknowledge: (evidence: readonly AgentChildWorkEvidence[]) => void
}

type ChildWorkLifetimeToken = {
  readonly childWorkLifetime: true
  command?: ReviewedCommand
}
export type BindCommandStarts = (result: AgentChildWorkReconcileOutcome | null | void) => void
const newToken = (): ChildWorkLifetimeToken => ({ childWorkLifetime: true })

type ChildLifetime = {
  run: string | undefined
  previous: Set<string>
  token: ChildWorkLifetimeToken
  closed: 'idle' | 'terminal' | 'stopped' | null
  kind: AgentChildWorkKind
}

type SessionWork = {
  open: Map<string, ChildLifetime>
  closed: Map<string, ChildLifetime>
}

export class StructuredAgentSessionOpenChildWork {
  private readonly sessions = new Map<string, SessionWork>()

  observe(
    sessionId: string,
    evidence: readonly AgentChildWorkEvidence[]
  ): BindCommandStarts | undefined {
    let commands: Map<number, ChildWorkLifetimeToken> | undefined
    for (const [index, edge] of evidence.entries()) {
      if (edge.type === 'session-ended') {
        this.sessions.delete(sessionId)
      } else if (edge.type === 'live') {
        const token = this.live(
          sessionId,
          edge.child.handle.id,
          edge.child.handle.runId,
          edge.restart === true,
          isLiveChildWork(edge.child),
          edge.child.kind
        )
        if (token && edge.child.kind === 'command') {
          commands ??= new Map()
          commands.set(index, token)
        }
      } else if (edge.type === 'ended' || edge.type === 'removed') {
        this.end(sessionId, edge.handle.id, edge.handle.runId)
      }
    }
    if (!commands) {
      return undefined
    }
    // A delayed admission can only bind the token observed on that exact edge.
    return (result) => {
      for (const [index, run] of result?.commandStarts ?? []) {
        const token = commands.get(index)
        if (token) {
          token.command = run
        }
      }
    }
  }

  /** Capture lifetimes before provider awaits so Stop cannot close replacement runs. */
  captureStops(sessionId: string, handleIds: readonly string[]): CapturedChildWorkStops {
    const captured = new Map<string, ChildWorkLifetimeToken | undefined>()
    for (const handleId of handleIds) {
      captured.set(handleId, this.capture(sessionId, handleId))
    }
    return {
      coversAll: () => this.sessions.get(sessionId)?.open.size === captured.size,
      current: (handleId, reviewed) =>
        captured.has(handleId) &&
        this.matches(sessionId, handleId, captured.get(handleId), reviewed),
      acknowledge: (evidence) => {
        for (const edge of evidence) {
          if (edge.type === 'stop-acknowledged') {
            const token = captured.get(edge.handleId)
            if (token) {
              this.stopped(sessionId, edge.handleId, token)
            }
          }
        }
      }
    }
  }

  /** Capture before Stop; reused run strings still require distinct lifetime tokens. */
  capture(sessionId: string, handleId: string): ChildWorkLifetimeToken | undefined {
    return this.sessions.get(sessionId)?.open.get(handleId)?.token
  }

  matches(
    sessionId: string,
    handleId: string,
    captured: ChildWorkLifetimeToken | undefined,
    reviewed?: ReviewedCommand
  ): boolean {
    if (
      reviewed &&
      (!captured?.command ||
        captured.command.childWorkId !== reviewed.childWorkId ||
        !agentChildWorkFencesEqual(captured.command.invocation, reviewed.invocation))
    ) {
      return false
    }
    return this.capture(sessionId, handleId) === captured
  }

  stopped(sessionId: string, handleId: string, token: ChildWorkLifetimeToken): void {
    const session = this.sessions.get(sessionId)
    const child = session?.open.get(handleId)
    if (!session || child?.token !== token) {
      return
    }
    child.closed = 'stopped'
    session.open.delete(handleId)
    this.retainClosed(session, handleId, child)
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  hasOpen(sessionId: string, filter?: 'non-agent'): boolean {
    const open = this.sessions.get(sessionId)?.open
    if (!open || open.size === 0) {
      return false
    }
    if (filter !== 'non-agent') {
      return true
    }
    for (const child of open.values()) {
      if (!isAgentChildWorkKind(child.kind)) {
        return true
      }
    }
    return false
  }

  handles(sessionId: string): Iterable<string> | undefined {
    const open = this.sessions.get(sessionId)?.open
    return open && open.size > 0 ? open.keys() : undefined
  }

  private live(
    sessionId: string,
    handleId: string,
    run: string | undefined,
    restart: boolean,
    active: boolean,
    kind: AgentChildWorkKind
  ): ChildWorkLifetimeToken | undefined {
    const session = this.sessions.get(sessionId) ?? {
      open: new Map<string, ChildLifetime>(),
      closed: new Map<string, ChildLifetime>()
    }
    this.sessions.set(sessionId, session)
    let child = session.open.get(handleId) ?? session.closed.get(handleId)
    if (!child) {
      child = { run, previous: new Set(), token: newToken(), closed: null, kind }
    } else {
      if (run !== undefined && child.previous.has(run)) {
        return
      }
      if (child.run === undefined && run !== undefined) {
        child.run = run
        if (child.closed === 'terminal' || (active && child.closed === 'stopped')) {
          child.token = newToken()
        }
      } else if (run !== undefined && run !== child.run) {
        if (child.run !== undefined) {
          this.recordPreviousRun(child.previous, child.run)
        }
        child.run = run
        child.token = newToken()
      } else if (restart || (active && child.closed === 'stopped')) {
        child.token = newToken()
      } else if (child.closed === 'terminal' && child.run !== undefined) {
        return
      } else if (child.closed === 'terminal') {
        // Runless producers cannot distinguish fresh starts from earlier runs.
        child.token = newToken()
      }
      child.kind = kind
    }
    child.closed = active ? null : 'idle'
    if (active) {
      session.closed.delete(handleId)
      session.open.set(handleId, child)
      return child.token
    }
    session.open.delete(handleId)
    this.retainClosed(session, handleId, child)
    return undefined
  }

  private end(sessionId: string, handleId: string, run: string | undefined): void {
    const session = this.sessions.get(sessionId)
    const child = session?.open.get(handleId) ?? session?.closed.get(handleId)
    if (!session || !child || (run !== undefined && child.previous.has(run))) {
      return
    }
    session.open.delete(handleId)
    // Runless terminal entries have no run id to fence late updates; drop them instead of retaining unbounded history.
    if (child.run === undefined && child.previous.size === 0) {
      session.closed.delete(handleId)
      if (session.open.size === 0 && session.closed.size === 0) {
        this.sessions.delete(sessionId)
      }
      return
    }
    // An ending may arrive before any evidence of its start.
    child.closed = 'terminal'
    this.retainClosed(session, handleId, child)
  }

  private retainClosed(session: SessionWork, handleId: string, child: ChildLifetime): void {
    session.closed.delete(handleId)
    session.closed.set(handleId, child)
    if (session.closed.size > MAX_CLOSED_HISTORY_PER_SESSION) {
      const oldest = session.closed.keys().next().value
      if (oldest !== undefined) {
        session.closed.delete(oldest)
      }
    }
  }

  private recordPreviousRun(previous: Set<string>, run: string): void {
    previous.delete(run)
    previous.add(run)
    if (previous.size > MAX_PREVIOUS_RUNS_PER_CHILD) {
      const oldest = previous.values().next().value
      if (oldest !== undefined) {
        previous.delete(oldest)
      }
    }
  }
}
