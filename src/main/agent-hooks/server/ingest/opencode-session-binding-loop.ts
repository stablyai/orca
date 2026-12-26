import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { lookupOpenCodeSessionPane } from '#shared/agent-hook-listener/opencode-session-registry'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { readOpenCodeBinderSessions } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type {
  BinderSessionRow,
  OpenCodeSessionCursor
} from '../../../foreign-sqlite-readers/opencode-binder-sessions-result'
import {
  type ProcessIdentityRow,
  sweepProcessIdentities
} from '../../../opencode/session-correlation/opencode-client-sweep'
import {
  advanceBinderCursor,
  applyBinderOwnerships,
  type BinderPaneSnapshot,
  defaultOpenCodeDbPath,
  listBinderPaneSnapshots,
  OPENCODE_SESSION_CURSOR_START,
  runOpenCodeBinderRound
} from '../../../opencode/session-correlation/opencode-session-binder'
import type { HookServerStartOptions } from '../transport/hook-server-start-options'

const OPENCODE_BINDER_INTERVAL_MS = 60_000
const OPENCODE_BINDER_KICK_DEBOUNCE_MS = 10_000
// Pane inventory can lag session births; retry unbound sessions within this window.
const OPENCODE_BINDER_UNBOUND_RETRY_MS = 10 * 60_000
const OPENCODE_BINDER_PARENTS_MAX = 2_000
const OPENCODE_BINDER_UNBOUND_MAX = 500

export type OpenCodeBinderLoopDeps = {
  now: () => number
  dbPath: () => string
  /** The default reader resolves [] when the store or worker cannot answer. */
  listSessions: (dbPath: string, cursor: OpenCodeSessionCursor) => Promise<BinderSessionRow[]>
  listPanes: () => BinderPaneSnapshot[]
  sweep: () => Promise<ProcessIdentityRow[]>
}

/** Bind shared OpenCode 1 serve sessions to attach panes; remove with OpenCode 1 support (#21359). */
export class OpenCodeSessionBindingLoop {
  private timer: ReturnType<typeof setInterval> | null = null
  private kickTimer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private generation = 0
  private watermark: OpenCodeSessionCursor = { ...OPENCODE_SESSION_CURSOR_START }
  private parents = new Map<string, string | null>()
  private unbound = new Map<string, { row: BinderSessionRow; firstSeenMs: number }>()
  private deps: OpenCodeBinderLoopDeps = {
    now: () => Date.now(),
    dbPath: () => defaultOpenCodeDbPath(),
    listSessions: (dbPath, cursor) => readOpenCodeBinderSessions(dbPath, cursor),
    listPanes: () => listBinderPaneSnapshots(),
    sweep: () => sweepProcessIdentities()
  }

  constructor(
    private readonly host: {
      hookState: () => HookListenerState
      localHookFilter: () => HookServerStartOptions['allowLocalHook']
    }
  ) {}

  private allowed(): boolean {
    return this.host.localHookFilter()?.('opencode') !== false
  }

  /** Keep tests away from the user's database and process table. */
  setDepsForTests(deps: Partial<OpenCodeBinderLoopDeps>): void {
    this.deps = { ...this.deps, ...deps }
  }

  start(): void {
    if (!this.allowed()) {
      if (this.timer || this.kickTimer || this.running) {
        this.stop()
      }
      return
    }
    if (this.timer) {
      return
    }
    this.timer = setInterval(() => {
      void this.runRound()
    }, OPENCODE_BINDER_INTERVAL_MS)
    if (this.timer.unref) {
      this.timer.unref()
    }
    // Bind existing sessions immediately instead of leaving their initial stamp for a full interval.
    void this.runRound()
  }

  stop(): void {
    // Invalidate in-flight rounds so they cannot restore stopped state.
    this.generation += 1
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.kickTimer) {
      clearTimeout(this.kickTimer)
      this.kickTimer = null
    }
    this.running = false
    this.watermark = { ...OPENCODE_SESSION_CURSOR_START }
    this.parents.clear()
    this.unbound.clear()
  }

  /** Coalesce birth-triggered kicks so new sessions bind before the next poll. */
  kick(source: AgentHookSource): void {
    if (this.host.localHookFilter() && source !== 'opencode') {
      return
    }
    if (!this.allowed() || this.kickTimer) {
      return
    }
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null
      void this.runRound()
    }, OPENCODE_BINDER_KICK_DEBOUNCE_MS)
    if (this.kickTimer.unref) {
      this.kickTimer.unref()
    }
  }

  async runRound(): Promise<number> {
    if (!this.allowed() || this.running) {
      return 0
    }
    this.running = true
    // An obsolete round's finally must not clear a restarted loop's running flag.
    const generation = this.generation
    try {
      const deps = this.deps
      const nowMs = deps.now()
      const fresh = await deps.listSessions(deps.dbPath(), this.watermark)
      // Stop resets state and watermark while the worker may still be reading.
      if (generation !== this.generation) {
        return 0
      }
      const sessions = [...fresh]
      for (const [id, entry] of this.unbound) {
        if (nowMs - entry.firstSeenMs > OPENCODE_BINDER_UNBOUND_RETRY_MS) {
          this.unbound.delete(id)
          continue
        }
        if (!fresh.some((row) => row.id === id)) {
          sessions.push(entry.row)
        }
      }
      if (sessions.length === 0) {
        return 0
      }
      const panes = deps.listPanes()
      const processes = panes.length === 0 ? [] : await deps.sweep()
      if (generation !== this.generation) {
        return 0
      }
      const knownOwners = new Map<string, string>()
      for (const session of sessions) {
        const bound = lookupOpenCodeSessionPane(this.host.hookState(), session.id)
        if (bound) {
          knownOwners.set(session.id, bound.paneKey)
        }
        this.parents.delete(session.id)
        this.parents.set(session.id, session.parentId)
      }
      while (this.parents.size > OPENCODE_BINDER_PARENTS_MAX) {
        const oldest = this.parents.keys().next().value
        if (oldest === undefined) {
          break
        }
        this.parents.delete(oldest)
      }
      const { ownerships } = runOpenCodeBinderRound({
        nowMs,
        sessions,
        panes,
        processes,
        knownOwners,
        parentBySessionId: this.parents
      })
      const boundIds = new Set(ownerships.map((ownership) => ownership.sessionId))
      const applied = applyBinderOwnerships(this.host.hookState(), panes, ownerships, nowMs)
      for (const session of sessions) {
        if (knownOwners.has(session.id) || boundIds.has(session.id)) {
          this.unbound.delete(session.id)
          continue
        }
        if (!this.unbound.has(session.id)) {
          if (this.unbound.size >= OPENCODE_BINDER_UNBOUND_MAX) {
            break
          }
          this.unbound.set(session.id, { row: session, firstSeenMs: nowMs })
        }
      }
      // Untracked rows must remain before the watermark so the next round can retry them.
      this.watermark = advanceBinderCursor({
        fresh,
        isHandled: (sessionId) =>
          knownOwners.has(sessionId) || boundIds.has(sessionId) || this.unbound.has(sessionId),
        current: this.watermark
      })
      return applied
    } catch (err) {
      // Binder failure must not break hook serving; the next round retries.
      console.warn('[opencode-binder] round failed; keeping stamped attribution', err)
      return 0
    } finally {
      if (generation === this.generation) {
        this.running = false
      }
    }
  }
}
