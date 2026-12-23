import { promptPublicationFor } from '../external-conversations/external-conversation-prompt-publication'
import {
  cloudConversation,
  type ConnectorEvent,
  type ConnectorPrompt
} from '../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type {
  PromptPublication,
  PromptPublicationStatus
} from '../external-conversations/external-conversation-prompt-publication'

const key = (paneKey: string, conversation: unknown) => JSON.stringify([paneKey, conversation])
type Start = () => (status: PromptPublicationStatus) => void

/** Receipt callbacks stay off the wire and outlive a retired client only for their own occurrence. */
export class ConnectorPromptPublications {
  private readonly starts = new WeakMap<ConnectorEvent, Start[]>()

  bind(local: ConversationSnapshot | ConversationEvent, wire: ConnectorEvent): void {
    const starts: Start[] = []
    // Kept by the prompt's own id, which the wire's may digest.
    const add = (
      publication: PromptPublication | undefined,
      promptId: string | undefined,
      shown: ConnectorPrompt | null
    ) => {
      if (publication && promptId && shown) {
        starts.push(() => publication.start({ ...shown, promptId }))
      }
    }
    if (local.kind === 'snapshot' && wire.kind === 'snapshot') {
      const entries = new Map(
        local.conversations.map((entry) => [
          key(entry.paneKey, cloudConversation(entry.conversation)),
          entry
        ])
      )
      for (const entry of wire.conversations) {
        const known = entries.get(key(entry.paneKey, entry.conversation))
        add(known && promptPublicationFor(known), known?.prompt?.promptId, entry.prompt)
      }
    } else if (local.kind === 'prompt' && wire.kind === 'prompt' && !wire.answered) {
      add(promptPublicationFor(local), local.prompt.promptId, wire.prompt)
    }
    if (starts.length) {
      this.starts.set(wire, starts)
    }
  }

  requestsFor(batch: readonly ConnectorEvent[]) {
    const starts = batch.flatMap((event) => this.starts.get(event) ?? [])
    if (!starts.length) {
      return undefined
    }
    let settled: ((status: PromptPublicationStatus) => void)[] = []
    return {
      started: () => {
        settled = starts.map((start) => start())
      },
      settled: (status: PromptPublicationStatus) => {
        for (const finish of settled) {
          finish(status)
        }
        settled = []
      }
    }
  }
}
