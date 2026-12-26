import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModAsk,
  type AgentSessionModPaneEvent,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster,
  type AgentSessionModStatusLine
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import {
  ClaudeModPaneSurface,
  type ClaudeModPaneConnection,
  type ClaudeModPaneHubPort
} from './claude-mod-pane-surface'
import { readClaudeModStatus, type ClaudeModInvalidation } from './claude-mod-pane-frames'

type Listener = (event: AgentSessionModPaneEvent) => void
/** `reader` is the name a window gives its presses. */
type Subscriber = { listener: Listener; reader: string | null }

/** Each chat's attached pane surface, and the panels reading it; a reader outlives the processes
 *  its chat starts and ends. */
export class ClaudeModPaneHub implements ClaudeModPaneHubPort {
  private readonly surfaces = new Map<string, ClaudeModPaneSurface>()
  private readonly listeners = new Map<string, Set<Subscriber>>()
  // Each process's status lines by plugin; a mod may set one before its chat attaches.
  private readonly status = new WeakMap<object, Map<string, string>>()

  /** Once a chat's process opens: from then on a pane's ask for the keyboard opens it in the panel
   *  instead of ending the turn. A CLI that draws no panes for a surface is left as it was. */
  attach(
    sessionId: string,
    connection: ClaudeModPaneConnection,
    capabilities: readonly string[]
  ): void {
    if (
      this.surfaces.get(sessionId)?.connection === connection ||
      !ClaudeModPaneSurface.drawsFor(connection, capabilities)
    ) {
      return
    }
    const surface = new ClaudeModPaneSurface(sessionId, connection, this)
    this.surfaces.get(sessionId)?.end()
    this.surfaces.set(sessionId, surface)
    this.publish(surface, surface.roster)
    surface.attach()
  }

  /** True for a roster push the chat's attached surface took, which no other reader acts on.
   *  `unhandledFocus` ends the turn if the push asks for the keyboard and the attach then fails. */
  observe(
    sessionId: string,
    connection: unknown,
    message: Record<string, unknown>,
    unhandledFocus?: () => void
  ): boolean {
    const surface = this.surfaces.get(sessionId)
    const status = readClaudeModStatus(message)
    if (status && typeof connection === 'object' && connection !== null) {
      const lines = this.status.get(connection) ?? new Map<string, string>()
      this.status.set(connection, lines)
      if (status.text) {
        lines.set(status.plugin, status.text)
      } else {
        lines.delete(status.plugin)
      }
      if (surface?.connection !== connection) {
        return false
      }
      this.emit(sessionId, this.chrome(surface))
      return true
    }
    return (
      surface !== undefined &&
      surface.connection === connection &&
      surface.observe(message, unhandledFocus)
    )
  }

  publish(surface: ClaudeModPaneSurface, roster: AgentSessionModPaneRoster): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, { type: 'roster', roster })
    }
  }

  invalidate(surface: ClaudeModPaneSurface, stale: ClaudeModInvalidation): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, { type: 'invalidate', ...stale })
    }
  }

  toast(
    surface: ClaudeModPaneSurface,
    toast: AgentSessionModStatusLine & { timeoutMs: number | null }
  ): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, { type: 'toast', ...toast })
    }
  }

  ask(
    surface: ClaudeModPaneSurface,
    askId: string,
    reader: string | null,
    ask: AgentSessionModAsk
  ): boolean {
    const { sessionId } = surface
    if (this.surfaces.get(sessionId) !== surface) {
      return false
    }
    // Only the window that pressed learns the ask, so no other reads its text or can answer it.
    const asked = this.readersOf(sessionId, reader)
    this.tell(asked, { type: 'ask', askId, reader, ask })
    return asked.length > 0
  }

  askEnded({ sessionId }: ClaudeModPaneSurface, askId: string, reader: string | null): void {
    this.tell(this.readersOf(sessionId, reader), { type: 'ask-ended', askId })
  }

  private readersOf(sessionId: string, reader: string | null): Subscriber[] {
    return [...(this.listeners.get(sessionId) ?? [])].filter(
      (subscriber) => reader === null || subscriber.reader === reader
    )
  }

  placed(surface: ClaudeModPaneSurface): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, { type: 'placed', rows: surface.placedRows.rows })
    }
  }

  attached(surface: ClaudeModPaneSurface): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, this.chrome(surface))
    }
  }

  private chrome(surface: ClaudeModPaneSurface | undefined): AgentSessionModPaneEvent {
    const lines = surface && this.status.get(surface.connection)
    return {
      type: 'chrome',
      live: surface?.drawsSites ?? false,
      status: [...(lines ?? [])].map(([plugin, text]) => ({ plugin, text }))
    }
  }

  ended(surface: ClaudeModPaneSurface): void {
    if (this.surfaces.get(surface.sessionId) !== surface) {
      return
    }
    this.surfaces.delete(surface.sessionId)
    this.emit(surface.sessionId, { type: 'roster', roster: EMPTY_AGENT_SESSION_MOD_PANE_ROSTER })
    this.emit(surface.sessionId, this.chrome(undefined))
    this.emit(surface.sessionId, { type: 'placed', rows: [] })
  }

  subscribe(sessionId: string, listener: Listener, reader: string | null = null): () => void {
    let set = this.listeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.listeners.set(sessionId, set)
    }
    const subscriber = { listener, reader }
    set.add(subscriber)
    listener({
      type: 'roster',
      roster: this.surfaces.get(sessionId)?.roster ?? EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
    })
    listener(this.chrome(this.surfaces.get(sessionId)))
    // Sent when empty too: a reader that was away may still hold rows since removed.
    listener({ type: 'placed', rows: this.surfaces.get(sessionId)?.placedRows.rows ?? [] })
    return () => {
      set.delete(subscriber)
      if (set.size === 0 && this.listeners.get(sessionId) === set) {
        this.listeners.delete(sessionId)
      }
    }
  }

  act(
    sessionId: string,
    operation: AgentSessionModPaneOperation
  ): Promise<AgentSessionModPaneResult> {
    const surface = this.surfaces.get(sessionId)
    return surface ? surface.act(operation) : Promise.resolve({ status: 'not-running' })
  }

  private emit(sessionId: string, event: AgentSessionModPaneEvent): void {
    this.tell(this.listeners.get(sessionId) ?? [], event)
  }

  private tell(subscribers: Iterable<Subscriber>, event: AgentSessionModPaneEvent): void {
    for (const { listener } of subscribers) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[claude-mod-panes] a pane reader failed', error)
      }
    }
  }
}
