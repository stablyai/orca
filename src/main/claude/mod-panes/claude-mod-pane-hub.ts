import {
  EMPTY_AGENT_SESSION_MOD_PANE_ROSTER,
  type AgentSessionModPaneEvent,
  type AgentSessionModPaneOperation,
  type AgentSessionModPaneResult,
  type AgentSessionModPaneRoster
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import {
  ClaudeModPaneSurface,
  type ClaudeModPaneConnection,
  type ClaudeModPaneHubPort
} from './claude-mod-pane-surface'

type Listener = (event: AgentSessionModPaneEvent) => void

/** Each chat's attached pane surface, and the panels reading it; a reader outlives the processes
 *  its chat starts and ends. */
export class ClaudeModPaneHub implements ClaudeModPaneHubPort {
  private readonly surfaces = new Map<string, ClaudeModPaneSurface>()
  private readonly listeners = new Map<string, Set<Listener>>()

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

  invalidate(surface: ClaudeModPaneSurface, paneIds: string[] | null): void {
    if (this.surfaces.get(surface.sessionId) === surface) {
      this.emit(surface.sessionId, { type: 'invalidate', paneIds })
    }
  }

  ended(surface: ClaudeModPaneSurface): void {
    if (this.surfaces.get(surface.sessionId) !== surface) {
      return
    }
    this.surfaces.delete(surface.sessionId)
    this.emit(surface.sessionId, { type: 'roster', roster: EMPTY_AGENT_SESSION_MOD_PANE_ROSTER })
  }

  subscribe(sessionId: string, listener: Listener): () => void {
    let set = this.listeners.get(sessionId)
    if (!set) {
      set = new Set()
      this.listeners.set(sessionId, set)
    }
    set.add(listener)
    listener({
      type: 'roster',
      roster: this.surfaces.get(sessionId)?.roster ?? EMPTY_AGENT_SESSION_MOD_PANE_ROSTER
    })
    return () => {
      set.delete(listener)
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
    for (const listener of this.listeners.get(sessionId) ?? []) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[claude-mod-panes] a pane reader failed', error)
      }
    }
  }
}
