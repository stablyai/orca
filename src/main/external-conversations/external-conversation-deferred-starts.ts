// A delivery's turn start told only once its own provider turn exists: a pending send on an idle
// chat may be refused (paused) before any turn runs, and a start told then would never end.
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ChatNews } from './external-conversation-chat'
import type { ChatTurnsDeps } from './external-conversation-chat-turns-deps'

type Linked = { link: ExternalConversationLink; workspace: { worktreeId: string } }
type Tell = (paneKey: string, linked: Linked, at: number) => void
type Held = {
  linked: Linked
  at: number
  /** The waiting sends whose own turn this start is (keyed); null for a turn begun elsewhere. */
  sends: readonly string[] | null
  /** The chat's newest turn when it was held: that turn's late end is not this start's. */
  before: string | null
}
export type DeferredStartsDeps = Pick<
  ChatTurnsDeps,
  'turnStartedAt' | 'turnOpener' | 'chatTurnSends' | 'latestTurnId'
>

export class DeferredStarts {
  private readonly starts = new Map<string, Held>()

  constructor(
    private readonly deps: DeferredStartsDeps,
    private readonly tell: Tell,
    /** The pane's turn date, and whether it was last seen working (before this observe). */
    private readonly pane: (paneKey: string) => { at: number | undefined; working: boolean }
  ) {}

  /** Whether a provider turn runs, as far as this host reads it (always, without the read). */
  private turnRuns(sessionId: string): boolean {
    return !this.deps.turnStartedAt || this.deps.turnStartedAt(sessionId) !== null
  }

  /** Holds the start while no provider turn runs; false when it can be told now. A keyed start
   *  waits for a turn the delivery's own send opened. */
  hold(paneKey: string, linked: Linked, at: number, keyed: boolean): boolean {
    const sessionId = linked.link.sessionId
    if (this.turnRuns(sessionId)) {
      return false
    }
    // Keyed only to sends it knows: a mark with none waiting (an adopted run's) keeps any turn.
    const waiting = keyed ? this.deps.chatTurnSends(sessionId) : undefined
    const sends = waiting?.length ? waiting : null
    const before = this.deps.latestTurnId?.(sessionId) ?? null
    this.starts.set(paneKey, { linked, at, sends, before })
    return true
  }

  /** What a snapshot may say of the pane's turn: working and its id only once its start is told. */
  publishable(link: Pick<ExternalConversationLink, 'paneKey' | 'sessionId'>): boolean {
    return !this.starts.has(link.paneKey) && this.turnRuns(link.sessionId)
  }

  /** Tells a held start once its own provider turn runs; another send's turn never takes it. */
  flush(paneKey: string): void {
    const start = this.starts.get(paneKey)
    if (!start) {
      return
    }
    const pane = this.pane(paneKey)
    const sessionId = start.linked.link.sessionId
    // A later turn took the pane: never this start's.
    if (pane.at !== start.at) {
      this.starts.delete(paneKey)
      return
    }
    // A provider turn seen after the lead stopped working is a later turn's, not this start's.
    if (!pane.working || (this.deps.turnStartedAt?.(sessionId) ?? null) === null) {
      return
    }
    const opener = start.sends ? this.deps.turnOpener(sessionId)?.itemId : undefined
    if (start.sends && opener === undefined) {
      // Its opener not read yet: wait, rather than guess whose turn runs.
      return
    }
    this.starts.delete(paneKey)
    if (!start.sends || (opener !== undefined && start.sends.includes(opener))) {
      this.tell(paneKey, start.linked, start.at)
    }
  }

  /** At an end: a turn ended with its start held is told it first; a paused send's never ran, and
   *  the late end of the turn before it is not its own (it stays held). */
  ended(paneKey: string, news: ChatNews): void {
    const start = this.starts.get(paneKey)
    if (!start || news.kind === 'prompt') {
      return
    }
    if (
      news.kind === 'turn-ended' &&
      news.requestId !== undefined &&
      news.requestId === start.before
    ) {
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
