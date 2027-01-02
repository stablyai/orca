import type { ChatAgentWatchdogPane } from './chat-agent-watchdog-types'

/** A counter per pane, bumped by every fact that can outdate a decision (a user stop, a shell finish, an exit or a
 *  running agent recorded, including one the user started by hand): anything decided across a wait acts only if its pane's generation has not moved. */
export class ChatAgentPaneGenerations {
  private readonly byPane = new Map<string, number>()

  constructor(
    private readonly readForeground: (
      pane: ChatAgentWatchdogPane
    ) => Promise<'agent' | 'shell' | 'unknown'>
  ) {}

  bump(paneKey: string): void {
    this.byPane.set(paneKey, (this.byPane.get(paneKey) ?? 0) + 1)
  }

  /** True while nothing has outdated what the caller saw when it asked. */
  check(paneKey: string): () => boolean {
    const generation = this.byPane.get(paneKey)
    return () => this.byPane.get(paneKey) === generation
  }

  /** A foreground read with the check its caller repeats right before acting on it, since a finish can land between
   *  the read and the caller resuming. `isCurrent` defaults to the pane's generation now. */
  async read(
    pane: ChatAgentWatchdogPane,
    isCurrent: () => boolean = this.check(pane.paneKey)
  ): Promise<{ foreground: 'agent' | 'shell' | 'unknown'; isCurrent: () => boolean }> {
    return { foreground: await this.readForeground(pane), isCurrent }
  }

  /** A check that also reads the terminal again and passes only on a shell in front: an agent found in front is
   *  reported to `onAgent`, which records it (bumping the generation). */
  confirmShell(
    pane: ChatAgentWatchdogPane,
    isCurrent: () => boolean,
    onAgent: () => void
  ): () => Promise<boolean> {
    return async () => {
      const { foreground } = await this.read(pane, isCurrent)
      if (foreground === 'agent' && isCurrent()) {
        onAgent()
      }
      // An unknown read may hide an agent the user started meanwhile: never stopped on it.
      return isCurrent() && foreground === 'shell'
    }
  }

  forget(paneKey: string): void {
    this.byPane.delete(paneKey)
  }
}
