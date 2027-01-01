// Inert: a bot is no longer woken on its workers' pull requests; it makes a wait when it should follow
// one. connector-cloud-install.ts still builds this waker and takes pull
// request events with it, so they are accepted and dropped. Delete both with that file's cleanup.
import type { PrEvent } from '#shared/connectors/connector-pr-event-contract'
import type {
  ConversationKey,
  ConnectorMessage
} from '../../external-conversations/external-conversation-types'

type BotPrWakerDeps = {
  record: unknown
  now: () => number
  send: (address: ConversationKey, deliveryId: string, message: ConnectorMessage) => unknown
  wait: (ms: number) => Promise<unknown>
  workerActivity: (dispatchId: string) => Promise<unknown>
}

export class BotPrWaker {
  constructor(_deps: BotPrWakerDeps) {}

  /** Drops the event: nothing wakes a bot on it. */
  async handle(_deliveryId: string, _event: PrEvent): Promise<void> {}

  resume(): void {}
}
