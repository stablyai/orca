import type {
  AgentJournalPromptCancelCause,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionPromptQuestions } from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot
} from './external-conversation-events'
import { findLinkForPane } from './external-conversation-links'
import { conversationWorking } from './external-conversation-turn-state'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { PROMPT_ATTENTION_HOLD_MS } from '../native-chat/agent-session-wire/observations/structured-agent-session-prompt-hold'
import { chatPaneKey, type ChatNews } from './external-conversation-chat'

type ShownPrompt = Extract<ConversationEvent, { kind: 'prompt' }>
export type PendingPromptsRead = (
  sessionId: string
) => readonly Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'>[]
type AnsweredPromptsDeps = Pick<
  ConversationEventsDeps,
  'store' | 'readHookRow' | 'pendingPrompts' | 'resolvedPrompt' | 'now'
> & {
  news: (news: ChatNews) => void
  emit: (event: ConversationEvent) => void
}

function answeredWith(item: AgentJournalRenderItem | null): string | undefined {
  const body = item?.body
  if (
    !body ||
    (body.kind !== 'approval' && body.kind !== 'question') ||
    body.resolution.state !== 'resolved'
  ) {
    return undefined
  }
  const resolution = body.resolution
  let labels: string[]
  if (body.kind === 'approval') {
    labels = body.options
      .filter((option) => option.id === resolution.selectedOptionId)
      .map((option) => option.label)
  } else {
    const answers = resolution.answers
    if (!answers || answers.some((answer) => answer.other !== undefined)) {
      return undefined
    }
    const questions = agentSessionPromptQuestions(body)
    labels = answers.flatMap(
      (answer) =>
        questions
          .find((question) => question.id === answer.questionId)
          ?.options.filter((option) => answer.optionIds.includes(option.id))
          .map((option) => option.label) ?? []
    )
  }
  return sliceAtCodeUnitLimit(labels.join(', '), 80) || undefined
}

/** Recorded when a prompt's turn went with it; after any other cause that turn may work on. */
const TURN_WENT_TOO: readonly (AgentJournalPromptCancelCause | undefined)[] = [
  'turnEnded',
  'agentEnded',
  'restarted'
]

/** Prompts told to the cloud, by pane, until the agent works past one: someone answered it in Orca.
 *  A conversation is shown its chat's first pending prompt, then the next once that is answered. */
export class AnsweredPrompts {
  private readonly shown = new Map<string, ShownPrompt>()
  // The prompt each pane's conversation was last told of live (a snapshot's tells none).
  private readonly told = new Map<string, string>()
  private readonly settling = new Set<string>()
  private generation = 0

  constructor(private readonly deps: AnsweredPromptsDeps) {}

  /** The pane's turn is working again, as the watch's snapshot judges it. */
  private working(paneKey: string): boolean {
    return (
      findLinkForPane(this.deps.store, paneKey) !== null &&
      conversationWorking(this.deps.readHookRow(paneKey))
    )
  }

  /** The pane's chat's pending prompts, the one connectors show first. */
  private pending(paneKey: string) {
    const sessionId = findLinkForPane(this.deps.store, paneKey)?.link.sessionId
    return (sessionId && this.deps.pendingPrompts(sessionId)) || []
  }

  /**
   * The chat's news, passed on. Prompt news names the prompt whose attention hold ended: told only
   * when that prompt is the first pending, and never before an answer given in Orca is.
   */
  tell(news: ChatNews): void {
    const paneKey = chatPaneKey(news.sessionId)
    if (
      news.kind !== 'prompt' ||
      !news.promptId ||
      (!this.settling.has(paneKey) && this.pending(paneKey)[0]?.itemId === news.promptId)
    ) {
      this.deps.news(news)
    }
  }

  /**
   * Every prompt the watch tells, live or in a snapshot. One a turn end already dropped needs no
   * forgetting: the cloud closed its card then, so a later answered report changes nothing.
   */
  saw(event: ConversationEvent | ConversationSnapshot): void {
    if (event.kind === 'snapshot') {
      for (const { conversation, worktreeId, paneKey, prompt } of event.conversations) {
        if (prompt) {
          this.shown.set(paneKey, { kind: 'prompt', conversation, worktreeId, paneKey, prompt })
        }
      }
    } else if (event.kind === 'prompt' && !event.answered) {
      this.shown.set(event.paneKey, event)
      this.told.set(event.paneKey, event.prompt.promptId)
    }
  }

  /** A connector's own answer, which the cloud already knows of, so it is never told as answered in
   *  Orca. Returns how to keep it again if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const shown = this.shown.get(paneKey)
    if (shown?.prompt.promptId !== promptId) {
      return () => {}
    }
    this.shown.delete(paneKey)
    this.told.set(paneKey, promptId)
    return () => {
      if (!this.shown.has(paneKey)) {
        this.shown.set(paneKey, shown)
      }
    }
  }

  settle(paneKey: string): void {
    const shown = this.shown.get(paneKey)
    if (!shown && !this.told.has(paneKey)) {
      return
    }
    const first = this.pending(paneKey)[0]?.itemId
    if (!shown) {
      this.next(paneKey)
      return
    }
    // Working again, or on to another prompt (they leave the list only answered): answered in Orca.
    if (this.working(paneKey) || (first !== undefined && first !== shown.prompt.promptId)) {
      this.shown.delete(paneKey)
      this.settling.add(paneKey)
      const generation = this.generation
      const emit = (item: AgentJournalRenderItem | null, unanswered = false) => {
        if (generation !== this.generation) {
          return
        }
        this.settling.delete(paneKey)
        if (!unanswered) {
          const label = answeredWith(item)
          this.deps.emit({ ...shown, answered: true, ...(label ? { answeredWith: label } : {}) })
        }
        this.next(paneKey)
      }
      if (shown.prompt.open && this.deps.resolvedPrompt) {
        const { sessionId } = shown.prompt.open
        void Promise.resolve(this.deps.resolvedPrompt(sessionId, shown.prompt.promptId))
          .then(async (item) => ({
            item,
            unanswered: item !== null && (await this.endedWithTurn(paneKey, sessionId, item))
          }))
          .catch(() => ({ item: null, unanswered: false }))
          .then(({ item, unanswered }) => emit(item, unanswered))
      } else {
        emit(null)
      }
    }
  }

  /** Cancelled along with its turn: nobody answered, and that turn's end or the next turn closes the card. */
  private async endedWithTurn(
    paneKey: string,
    sessionId: string,
    item: AgentJournalRenderItem
  ): Promise<boolean> {
    const { body, turnScope } = item
    if (
      (body.kind !== 'approval' && body.kind !== 'question') ||
      body.resolution.state !== 'cancelled'
    ) {
      return false
    }
    if (TURN_WENT_TOO.includes(body.resolution.cancelCause)) {
      return true
    }
    const row = this.deps.readHookRow(paneKey)
    if (!conversationWorking(row) || row?.mainAgent?.stopping) {
      return true
    }
    // The chat works, perhaps on a later turn than the one that asked.
    const asking =
      turnScope?.kind === 'turn'
        ? await this.deps.resolvedPrompt?.(sessionId, turnScope.turnItemId)
        : null
    const turn = asking && readAgentJournalTurn(asking.body)
    return turn ? turn.state !== 'running' : false
  }

  /** After an answer, the next pending prompt is told once its attention hold is over; one still
   *  in its hold is told by its own news. */
  private next(paneKey: string): void {
    const first = this.pending(paneKey)[0]
    if (!first) {
      this.told.delete(paneKey)
      return
    }
    const sessionId = findLinkForPane(this.deps.store, paneKey)?.link.sessionId
    if (
      sessionId &&
      !this.settling.has(paneKey) &&
      this.told.get(paneKey) !== first.itemId &&
      this.deps.now() - first.observedAt >= PROMPT_ATTENTION_HOLD_MS
    ) {
      this.deps.news({ kind: 'prompt', sessionId })
    }
  }

  clear(): void {
    this.generation += 1
    this.shown.clear()
    this.told.clear()
    this.settling.clear()
  }
}
