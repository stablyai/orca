import { randomUUID } from 'node:crypto'
import type {
  AgentSessionModAsk,
  AgentSessionModAskAnswer
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { MOD_ASK_CLAIM_MS } from '../../../shared/agent-session/mod-panes/answer-mod-ask'

// Past MOD_ASK_CLAIM_MS and the claim's own time. Claude Code gives an app 5 s; answering first keeps a late window from acting after the mod moved on.
const ASK_TIMEOUT_MS = 4_500
const MAX_PRESSES = 64
const PRESS_LIFETIME_MS = 60_000
const MAX_TEXT = 1_000_000
const UNDONE: AgentSessionModAskAnswer = { done: false }

/** The requests this answers, as `ui_attach` names them. */
export const CLAUDE_MOD_ASKS = ['ui_copy', 'ui_prompt_fill', 'ui_prompt_read']

function readAsk(subtype: string, request: Record<string, unknown>): AgentSessionModAsk | null {
  if (subtype === 'ui_prompt_read') {
    return { kind: 'read' }
  }
  const { text, mode, cursor } = request
  if (typeof text !== 'string' || text.length > MAX_TEXT) {
    return null
  }
  if (subtype === 'ui_copy') {
    return { kind: 'copy', text }
  }
  return subtype === 'ui_prompt_fill'
    ? {
        kind: 'fill',
        text,
        mode: mode === 'append' || mode === 'insert' ? mode : 'replace',
        cursor: typeof cursor === 'number' && Number.isInteger(cursor) ? Math.max(0, cursor) : null
      }
    : null
}

function wireAnswer(subtype: string, answer: AgentSessionModAskAnswer): Record<string, unknown> {
  switch (subtype) {
    case 'ui_copy':
      return { copied: answer.done }
    case 'ui_prompt_fill':
      return { filled: answer.done }
    default:
      return { text: answer.text ?? '', cursor: answer.cursor ?? 0 }
  }
}

/** What one agent's mods ask of the chat's window: which window pressed, and the answers awaited. */
export class ClaudeModAsks {
  private readonly presses = new Map<string, { reader: string; at: number }>()
  private readonly waiting = new Map<
    string,
    { settle: (answer: AgentSessionModAskAnswer) => void; giveUp: () => void }
  >()
  // Until when each ask no window has claimed may be.
  private readonly unclaimed = new Map<string, number>()
  private readonly claimed = new Map<string, string>()

  /** `emit` is false when the window asked, or any when none is named, does not read this chat. */
  constructor(
    private readonly emit: (
      askId: string,
      reader: string | null,
      ask: AgentSessionModAsk
    ) => boolean,
    /** Nobody waits for the ask any more, though a window may yet act on it. */
    private readonly ended: (askId: string, reader: string | null) => void
  ) {}

  pressed(reader: string): string {
    const id = randomUUID()
    this.presses.set(id, { reader, at: Date.now() })
    for (const oldest of this.presses.keys()) {
      if (this.presses.size <= MAX_PRESSES) {
        break
      }
      this.presses.delete(oldest)
    }
    return id
  }

  async take(
    subtype: string,
    request: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<Record<string, unknown>> {
    const ask = readAsk(subtype, request)
    const press = this.presses.get(String(request.answers_press))
    const reader = press && Date.now() - press.at < PRESS_LIFETIME_MS ? press.reader : null
    // A mod may write the clipboard only because the person pressed something it drew.
    if (ask === null || (ask.kind === 'copy' && reader === null)) {
      return wireAnswer(subtype, UNDONE)
    }
    return wireAnswer(subtype, await this.ask(reader, ask, signal))
  }

  /** Once for each ask, while there is time to act on it: what its answer must name. */
  claim(askId: string): string | undefined {
    const until = this.unclaimed.get(askId)
    this.unclaimed.delete(askId)
    if (until === undefined || performance.now() >= until) {
      return undefined
    }
    const claimId = randomUUID()
    this.claimed.set(askId, claimId)
    return claimId
  }

  answer(askId: string, claimId: string, answer: AgentSessionModAskAnswer): void {
    if (this.claimed.get(askId) === claimId) {
      this.waiting.get(askId)?.settle(answer)
    }
  }

  end(): void {
    for (const { giveUp } of this.waiting.values()) {
      giveUp()
    }
    this.presses.clear()
  }

  private ask(
    reader: string | null,
    ask: AgentSessionModAsk,
    signal: AbortSignal
  ): Promise<AgentSessionModAskAnswer> {
    return new Promise((resolve) => {
      const askId = randomUUID()
      const giveUp = (): void => {
        settle(UNDONE)
        this.ended(askId, reader)
      }
      const timer = setTimeout(giveUp, ASK_TIMEOUT_MS)
      const settle = (answer: AgentSessionModAskAnswer): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', giveUp)
        this.waiting.delete(askId)
        this.unclaimed.delete(askId)
        this.claimed.delete(askId)
        resolve(answer)
      }
      this.waiting.set(askId, { settle, giveUp })
      this.unclaimed.set(askId, performance.now() + MOD_ASK_CLAIM_MS)
      signal.addEventListener('abort', giveUp, { once: true })
      if (signal.aborted || !this.emit(askId, reader, ask)) {
        giveUp()
      }
    })
  }
}
