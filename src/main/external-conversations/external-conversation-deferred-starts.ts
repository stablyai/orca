// A delivery's turn start told only once a provider turn exists: a pending send on an idle chat may
// be refused (paused) before any turn runs, and a start told then would never end.
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ChatNews } from './external-conversation-chat'

type Linked = { link: ExternalConversationLink; workspace: { worktreeId: string } }
type Tell = (paneKey: string, linked: Linked, at: number) => void

export class DeferredStarts {
  private readonly starts = new Map<string, { linked: Linked; at: number }>()

  constructor(
    private readonly turnStartedAt: ((sessionId: string) => number | null) | undefined,
    private readonly tell: Tell,
    /** The pane's turn date, and whether it was last seen working (before this observe). */
    private readonly pane: (paneKey: string) => { at: number | undefined; working: boolean }
  ) {}

  /** Holds the start while no provider turn runs; false when it can be told now. */
  hold(paneKey: string, linked: Linked, at: number): boolean {
    if (!this.turnStartedAt || this.turnStartedAt(linked.link.sessionId) !== null) {
      return false
    }
    this.starts.set(paneKey, { linked, at })
    return true
  }

  /** Tells a held start once its provider turn runs. */
  flush(paneKey: string): void {
    const start = this.starts.get(paneKey)
    if (!start) {
      return
    }
    const pane = this.pane(paneKey)
    if (pane.at !== start.at) {
      this.starts.delete(paneKey)
      // A provider turn seen after the lead stopped working is a later turn's, not this start's.
    } else if (
      pane.working &&
      (this.turnStartedAt?.(start.linked.link.sessionId) ?? null) !== null
    ) {
      this.starts.delete(paneKey)
      this.tell(paneKey, start.linked, start.at)
    }
  }

  /** At an end: a turn ended with its start held is told it first; a paused send's never ran. */
  ended(paneKey: string, news: ChatNews): void {
    const start = this.starts.get(paneKey)
    if (!start || news.kind === 'prompt') {
      return
    }
    this.starts.delete(paneKey)
    if (
      news.kind === 'turn-ended' &&
      !news.pausedBeforeAgent &&
      this.pane(paneKey).at === start.at
    ) {
      this.tell(paneKey, start.linked, start.at)
    }
  }

  clear(): void {
    this.starts.clear()
  }
}
