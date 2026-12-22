import type { ChatAgentWatchdogDeps, ChatAgentWatchdogPane } from './chat-agent-watchdog-types'

/** A counter per pane, bumped by every fact that can outdate a decision (a user stop, a shell finish, an exit or a
 *  running agent recorded): anything decided across a wait acts only if its pane's generation has not moved. */
export class ChatAgentPaneGenerations {
  private readonly byPane = new Map<string, number>()

  constructor(private readonly readForeground: ChatAgentWatchdogDeps['readForeground']) {}

  bump(paneKey: string): void {
    this.byPane.set(paneKey, (this.byPane.get(paneKey) ?? 0) + 1)
  }

  /** True while nothing has outdated what the caller saw when it asked. */
  check(paneKey: string): () => boolean {
    const generation = this.byPane.get(paneKey)
    return () => this.byPane.get(paneKey) === generation
  }

  /** A foreground read, or null once a newer fact outdated it while it ran. */
  async readFresh(pane: ChatAgentWatchdogPane): Promise<'agent' | 'shell' | 'unknown' | null> {
    const isCurrent = this.check(pane.paneKey)
    const foreground = await this.readForeground(pane.ptyId, pane.agent)
    return isCurrent() ? foreground : null
  }

  forget(paneKey: string): void {
    this.byPane.delete(paneKey)
  }
}
