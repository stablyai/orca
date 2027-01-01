import type { AgentSessionAttentionEdge } from '#shared/agent-session/view/agent-session-attention'
import type { AgentSessionPromptKind } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import {
  onlyQuestions,
  PROMPT_ATTENTION_HOLD_MS,
  type PromptHoldGate
} from './structured-agent-session-prompt-hold'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import type { StructuredAgentSessionTurnCompletionFeedDeps } from './structured-agent-session-turn-completion-feed'
import type { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'

type Prompt = Extract<AgentSessionAttentionEdge, { type: 'prompt' }>['prompt']
type Chat = Pick<Prompt, 'scope' | 'sessionId' | 'journalCursor'>

/** Asks a prompt left open before a restart again, once the chat's agent is back to take the answer. */
export class ReopenedPrompts {
  // `open`: the prompts the chat was opened with, still open and not asked again yet.
  private readonly chats = new Map<
    string,
    {
      chat: Chat
      open: string[]
      onlyQuestions?: boolean
      promptKinds?: Readonly<Record<string, AgentSessionPromptKind>>
    }
  >()

  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly subscribers: Pick<TurnCompletionSubscriberRegistry, 'broadcast'>,
    private readonly gate: Pick<PromptHoldGate, 'isStopped'>,
    private readonly deps: () => Pick<
      StructuredAgentSessionTurnCompletionFeedDeps,
      'sessions' | 'now'
    >
  ) {}

  observe(
    chat: Chat,
    { pendingPromptIds, pendingPromptKinds, summary }: StructuredAgentSessionStatusState
  ): void {
    const known = this.chats.get(chat.sessionId)?.open
    const open = pendingPromptIds.filter((id) => !known || known.includes(id))
    this.chats.set(chat.sessionId, {
      chat,
      open,
      onlyQuestions: summary.attentionAsksOnlyQuestions,
      promptKinds: pendingPromptKinds
    })
  }

  /** Whether the prompt is still to be asked again: its agent is not back, or its hold runs. */
  willAsk = (sessionId: string, promptId: string): boolean =>
    this.chats.get(sessionId)?.open.includes(promptId) === true &&
    (this.timers.has(sessionId) || !this.isReady(sessionId))

  private readonly isReady = (sessionId: string): boolean =>
    this.deps().sessions.get(sessionId)?.child?.phase === 'ready'

  /** The agent is back. As if raised now: with a hold of its own, however short the restart. */
  askAgain(sessionId: string): void {
    clearTimeout(this.timers.get(sessionId))
    const raisedAt = this.deps().now()
    const timer = setTimeout(() => {
      this.timers.delete(sessionId)
      if (this.gate.isStopped() || !this.isReady(sessionId)) {
        return
      }
      const known = this.chats.get(sessionId)
      const promptId = known?.open.splice(0)[0]
      if (known && promptId !== undefined) {
        const asks = onlyQuestions(known.onlyQuestions)
        const promptKind = known.promptKinds?.[promptId]
        const prompt = {
          ...known.chat,
          raisedAt,
          promptId,
          ...(promptKind ? { promptKind } : {}),
          ...asks
        }
        this.subscribers.broadcast({ type: 'prompt', prompt }, 'reopened')
      }
    }, PROMPT_ATTENTION_HOLD_MS)
    timer.unref?.()
    this.timers.set(sessionId, timer)
  }

  forget(sessionId: string): void {
    clearTimeout(this.timers.get(sessionId))
    this.timers.delete(sessionId)
    this.chats.delete(sessionId)
  }

  clear(): void {
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers.clear()
    this.chats.clear()
  }
}
