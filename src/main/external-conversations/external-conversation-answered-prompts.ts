import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionPromptQuestions } from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  ConversationEvent,
  ConversationEventsDeps,
  ConversationSnapshot
} from './external-conversation-events'
import type { ChatNews } from './external-conversation-chat'
import { findLinkForPane } from './external-conversation-links'
import { conversationWorking } from './external-conversation-turn-state'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { conversationId } from './external-conversation-types'

type ShownPrompt = Extract<ConversationEvent, { kind: 'prompt' }>
type AnsweredPromptsDeps = Pick<
  ConversationEventsDeps,
  'store' | 'readHookRow' | 'pendingPromptIds' | 'resolvedPrompt'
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

/** Prompts told to the cloud, by pane, until the agent works past one: someone answered it in Orca. */
export class AnsweredPrompts {
  private readonly shown = new Map<string, ShownPrompt>()
  // The prompts pending beside each pane's shown one: connectors show one, then the next once it is answered.
  private readonly queued = new Map<string, Set<string>>()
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
  private pendingIds(paneKey: string): readonly string[] {
    const sessionId = findLinkForPane(this.deps.store, paneKey)?.link.sessionId
    return (sessionId && this.deps.pendingPromptIds?.(sessionId)) || []
  }

  /**
   * Every prompt the watch tells, live or in a snapshot. One a turn end already dropped needs no
   * forgetting: the cloud closed its card then, so a later answered report changes nothing.
   */
  saw(event: ConversationEvent | ConversationSnapshot): void {
    if (event.kind === 'snapshot') {
      for (const { conversation, worktreeId, paneKey, prompt } of event.conversations) {
        if (prompt) {
          this.show({ kind: 'prompt', conversation, worktreeId, paneKey, prompt })
        }
      }
    } else if (event.kind === 'prompt' && !event.answered) {
      this.show(event)
    }
  }

  /** Each raised prompt brings prompt news, but a conversation is shown its first until it is answered. */
  repeats(event: ConversationEvent): boolean {
    if (event.kind !== 'prompt' || event.answered) {
      return false
    }
    const shown = this.shown.get(event.paneKey)
    if (
      shown?.prompt.promptId !== event.prompt.promptId ||
      conversationId(shown.conversation) !== conversationId(event.conversation)
    ) {
      return false
    }
    // The news is for a prompt raised since the shown one: it waits beside it.
    this.show(shown)
    return true
  }

  private show(shown: ShownPrompt): void {
    this.shown.set(shown.paneKey, shown)
    const others = this.pendingIds(shown.paneKey).filter((id) => id !== shown.prompt.promptId)
    this.queued.set(shown.paneKey, new Set(others))
  }

  /** A connector's own answer, which the cloud already knows of, so it is never told as answered in
   *  Orca. Returns how to keep it again if the answer didn't land. */
  answering(paneKey: string, promptId: string): () => void {
    const shown = this.shown.get(paneKey)
    if (shown?.prompt.promptId !== promptId) {
      return () => {}
    }
    this.shown.delete(paneKey)
    return () => {
      if (!this.shown.has(paneKey)) {
        this.shown.set(paneKey, shown)
      }
    }
  }

  settle(paneKey: string): void {
    const shown = this.shown.get(paneKey)
    if (!shown && !this.queued.get(paneKey)?.size) {
      return
    }
    const first = this.pendingIds(paneKey)[0]
    if (!shown) {
      // None pending: nothing raised beside the answered one is left to show.
      if (first === undefined) {
        this.queued.delete(paneKey)
      }
      this.next(paneKey, first)
      return
    }
    // Working again, or on to another prompt: the shown one was answered in Orca.
    if (this.working(paneKey) || (first !== undefined && first !== shown.prompt.promptId)) {
      this.shown.delete(paneKey)
      this.settling.add(paneKey)
      const generation = this.generation
      const emit = (item: AgentJournalRenderItem | null) => {
        if (generation !== this.generation) {
          return
        }
        this.settling.delete(paneKey)
        const label = answeredWith(item)
        this.deps.emit({ ...shown, answered: true, ...(label ? { answeredWith: label } : {}) })
        this.next(paneKey, this.pendingIds(paneKey)[0])
      }
      if (shown.prompt.open && this.deps.resolvedPrompt) {
        void Promise.resolve(
          this.deps.resolvedPrompt(shown.prompt.open.sessionId, shown.prompt.promptId)
        )
          .catch(() => null)
          .then(emit)
      } else {
        emit(null)
      }
    }
  }

  /** A prompt raised beside the answered one is shown next, after that one's answer is told. */
  private next(paneKey: string, first: string | undefined): void {
    if (
      first !== undefined &&
      !this.settling.has(paneKey) &&
      this.queued.get(paneKey)?.has(first)
    ) {
      this.queued.get(paneKey)!.delete(first)
      const sessionId = findLinkForPane(this.deps.store, paneKey)?.link.sessionId
      if (sessionId) {
        this.deps.news({ kind: 'prompt', sessionId })
      }
    }
  }

  clear(): void {
    this.generation += 1
    this.shown.clear()
    this.queued.clear()
    this.settling.clear()
  }
}
