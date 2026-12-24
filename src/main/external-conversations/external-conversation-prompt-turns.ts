import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { PendingPrompt } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type {
  ConnectorPrompt,
  ConnectorPromptAudience
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
import { conversationPane } from './external-conversation-types'
import { isAsyncQuestionPrompt } from './external-conversation-chat-prompts'
import { opensRequest } from './external-conversation-turn-opener'
import { promptAudience, promptRaisedBy } from './external-conversation-prompt-audience'

export class PromptTurns {
  // Bot chats whose current turn, which their conversation didn't ask for, it was shown to see its
  // prompt: it hears that turn's state, never its words.
  readonly adopted = new Set<string>()
  // Who raised each chat's shown prompt, read once per prompt and conversation.
  private readonly audiences = new Map<
    string,
    { promptId: string; externalId: string; audience: ConnectorPromptAudience }
  >()

  // Async question prompts whose turn this conversation heard, kept across turn end.
  private readonly heardAsync = new Map<string, string>()

  constructor(
    private readonly deps: {
      promptsAudience: () => boolean
      turnOpener: (sessionId: string) => AgentJournalRenderItem | null
      asyncQuestionOpener: (sessionId: string) => AgentJournalRenderItem | null
      pendingPrompt: (link: ExternalConversationLink) => PendingPrompt | null
      keepAdoptedTurn: (
        linked: LinkedConversation,
        turn: ExternalConversationLink['adoptedTurn']
      ) => void
      turnOf: (paneKey: string) => number | null
      hears: (link: ExternalConversationLink) => boolean
      remember: (paneKey: string, at: number) => void
      emit: (event: ConversationEvent) => void
    }
  ) {}

  /** A bot's conversation is shown its chat's prompts whoever began the turn, but only to a cloud
   *  that routes them by who raised them; any other cloud hears none of that turn. */
  private showsUnheard(link: ExternalConversationLink): boolean {
    return Boolean(link.bot) && this.deps.promptsAudience()
  }

  adoptedTurn(link: ExternalConversationLink): boolean {
    if (this.adopted.has(link.paneKey)) {
      return true
    }
    // A watch begun since (a restart, a new hello) adopts the running turn the link kept, so its
    // end still tells no words, though its prompt was answered meanwhile.
    if (
      link.adoptedTurn &&
      this.deps.turnOpener(link.sessionId)?.itemId === link.adoptedTurn.itemId
    ) {
      this.adopted.add(link.paneKey)
      this.deps.remember(link.paneKey, link.adoptedTurn.at)
      return true
    }
    return false
  }

  /**
   * The prompt the conversation is shown, if any. A bot's conversation that didn't ask for the turn
   * first adopts it: it is told the turn began (when `tellStart`), with no delivery, and later that it
   * ended, with no message.
   */
  shownPrompt(linked: LinkedConversation, tellStart: boolean): ConnectorPrompt | null {
    const { link } = linked
    const prompt = this.deps.pendingPrompt(link)
    if (!prompt) {
      return null
    }
    const asyncQuestion = isAsyncQuestionPrompt(prompt)
    const opener = asyncQuestion
      ? this.deps.asyncQuestionOpener(link.sessionId)
      : this.deps.turnOpener(link.sessionId)
    const deliveryConv =
      opener?.body.kind === 'message' ? opener.body.connectorDelivery?.conversation : undefined
    const heard =
      this.deps.hears(link) ||
      // After a restart only the journal says the turn is the conversation's own.
      (!asyncQuestion && opensRequest(link, opener)) ||
      (asyncQuestion &&
        (this.heardAsync.get(link.paneKey) === prompt.promptId ||
          promptRaisedBy(link, opener) === 'conversation' ||
          (deliveryConv?.source === link.source && deliveryConv.externalId === link.externalId)))
    if (!heard && !this.showsUnheard(link)) {
      return null
    }
    if (asyncQuestion && heard) {
      this.heardAsync.set(link.paneKey, prompt.promptId)
    }
    const audience = link.bot ? this.audienceOf(link, prompt, opener) : undefined
    if (audience?.raisedBy === 'orca' && !this.deps.promptsAudience()) {
      return null
    }
    if (!asyncQuestion && (!heard || (audience?.raisedBy === 'orca' && !this.adoptedTurn(link)))) {
      this.adoptFor(linked, tellStart && !heard)
    }
    return audience ? { ...prompt, ...audience } : prompt
  }

  private adoptFor(linked: LinkedConversation, tellStart: boolean): void {
    const { link } = linked
    const at = this.deps.turnOf(link.paneKey)
    this.adopted.add(link.paneKey)
    const opener = this.deps.turnOpener(link.sessionId)
    if (opener && at !== null) {
      this.deps.keepAdoptedTurn(linked, { itemId: opener.itemId, at })
    }
    if (at === null) {
      return
    }
    this.deps.remember(link.paneKey, at)
    if (tellStart) {
      this.deps.emit({
        kind: 'turn-started',
        ...conversationPane(link, linked.workspace.worktreeId),
        at,
        adopted: true
      })
    }
  }

  private audienceOf(
    link: ExternalConversationLink,
    prompt: PendingPrompt,
    opener: AgentJournalRenderItem | null
  ): ConnectorPromptAudience {
    const known = this.audiences.get(link.paneKey)
    if (known?.promptId === prompt.promptId && known.externalId === link.externalId) {
      return known.audience
    }
    const audience = promptAudience(link, prompt, opener)
    this.audiences.set(link.paneKey, {
      promptId: prompt.promptId,
      externalId: link.externalId,
      audience
    })
    return audience
  }

  clear(): void {
    this.adopted.clear()
    this.audiences.clear()
    this.heardAsync.clear()
  }
}
