// Track provider-reported work even when display admission rejects its records.

import type { AgentChildWorkKind } from '#shared/agent-status/child-work/agent-status-child-work'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  isAgentChildWorkKind,
  isLiveChildWork
} from '#shared/agent-status/child-work/agent-status-child-work-liveness'

const MAX_CLOSED_HISTORY_PER_SESSION = 1_024
const MAX_PREVIOUS_RUNS_PER_CHILD = 256

export type ChildWorkLifetimeToken = { readonly childWorkLifetime: true }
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

export type ChildWorkFilter =
  | 'non-agent'
  | 'non-agent-or-owed'
  | 'blocks-limit-switch'
  | 'commands'
  | 'non-command'

export class StructuredAgentSessionOpenChildWork {
  private readonly sessions = new Map<string, SessionWork>()

  observe(sessionId: string, evidence: readonly AgentChildWorkEvidence[]): void {
    for (const edge of evidence) {
      if (edge.type === 'session-ended') {
        this.sessions.delete(sessionId)
      } else if (edge.type === 'live') {
        this.live(
          sessionId,
          edge.child.handle.id,
          edge.child.handle.runId,
          edge.restart === true,
          isLiveChildWork(edge.child),
          edge.child.kind
        )
      } else if (edge.type === 'ended' || edge.type === 'removed') {
        this.end(sessionId, edge.handle.id, edge.handle.runId)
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
    captured: ChildWorkLifetimeToken | undefined
  ): boolean {
    return this.capture(sessionId, handleId) === captured
  }

  coversCommands(
    sessionId: string,
    captured: ReadonlyMap<string, ChildWorkLifetimeToken | undefined>
  ): boolean {
    const open = this.sessions.get(sessionId)?.open
    if (!open || !open.size || open.size !== captured.size) {
      return false
    }
    for (const [id, child] of open) {
      if (child.kind !== 'command' || captured.get(id) !== child.token) {
        return false
      }
    }
    return true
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

  hasOpen(sessionId: string, filter?: ChildWorkFilter): boolean {
    const open = this.sessions.get(sessionId)?.open
    if (!open || open.size === 0) {
      return false
    }
    if (!filter) {
      return true
    }
    for (const child of open.values()) {
      const command = child.kind === 'command' || child.kind === 'monitor'
      if (filter !== 'non-command' && isAgentChildWorkKind(child.kind)) {
        continue
      }
      if (
        filter === 'non-agent' ||
        filter === 'non-agent-or-owed' ||
        (filter === 'commands') === command
      ) {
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
  ): void {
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
    } else {
      session.open.delete(handleId)
      this.retainClosed(session, handleId, child)
    }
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
