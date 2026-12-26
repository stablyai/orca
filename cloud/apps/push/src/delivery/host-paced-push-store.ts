import type { PushSendResult } from '@orca-cloud/push-contract/send-messages'
import { DurablePushStore } from './durable-push-store.js'
import { HostTurns } from './host-turns.js'

// Accepts one host's sends in turn, so a burst waits here instead of holding pooled connections.
export class HostPacedPushStore extends DurablePushStore {
  private readonly turns = new HostTurns()

  override accept(...args: Parameters<DurablePushStore['accept']>): Promise<PushSendResult> {
    return this.turns.run(args[0], () => super.accept(...args))
  }
}
