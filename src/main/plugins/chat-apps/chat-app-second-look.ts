import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ReadyAsker } from '../../external-conversations/external-conversation-chain'
import { refused } from '../../external-conversations/external-conversation-types'
import type { AdmissionDecision } from '../../local-connectors/admission'
import { canActOnLocalConversation } from '../../local-connectors/sender-role'
import type { ChatAppInboxAccount, ChatAppInboxDeps } from './chat-app-inbox'

/** A message can wait for its turn, and what allowed it may be gone by then. */
export class ChatAppSecondLook {
  /** What the second look said, if it turned the message down. */
  turnedDown: AdmissionDecision | null = null

  constructor(
    private readonly deps: Pick<ChatAppInboxDeps, 'state' | 'bot'>,
    private readonly account: ChatAppInboxAccount,
    private readonly message: ChatIncoming,
    /** Whether the owner still has the account. */
    private readonly isHere: () => boolean,
    /** The first look once more. */
    private readonly look: () => Promise<AdmissionDecision>
  ) {}

  private isOpen(): boolean {
    return this.isHere() && !this.deps.state.isClosed(this.account.id, this.message.chat.id)
  }

  readonly prepare =
    (asker: ConnectorAsker | undefined): ReadyAsker =>
    async () => {
      const decision: AdmissionDecision = this.isOpen() ? await this.look() : { kind: 'ignore' }
      if (decision.kind === 'admit' && asker) {
        return { ...asker, role: decision.role }
      }
      this.turnedDown = decision
      return refused('conversation_cancelled')
    }

  /** An answer to a question is for the owner and people on the list, not for a whole group. */
  readonly mayAnswer = (): boolean => {
    const { id, botId, owner } = this.account
    const bot = this.deps.bot(botId) ?? { members: [] }
    return (
      this.isOpen() && canActOnLocalConversation(bot, 'plugin', id, owner, this.message.sender.id)
    )
  }
}
