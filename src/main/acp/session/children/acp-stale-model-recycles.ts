import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { AcpStaleModelRecycle } from '../../turns/acp-message-execution-options'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'

/** One child recycle per send, or per chat and model when the process's model list predates the
 *  model: mail resends carry new ids. A model's claim clears once the child that runs it admits a send. */
export class AcpStaleModelRecycles {
  private readonly claimed = new BoundedMap<string, true>({ maxEntries: 2_048 })
  constructor(private readonly retire: (sessionId: string) => void) {}

  forSend(
    send: { sessionId: string; clientMessageId: string },
    fallback: { throwIfWithdrawn: () => void },
    freshlyListsModel: AcpStructuredSessionAdapterDeps['freshlyListsModel']
  ): AcpStaleModelRecycle {
    const { sessionId, clientMessageId } = send
    return {
      claim: (model) =>
        this.claim(
          sessionId,
          model === undefined ? `message:${clientMessageId}` : `model:${model}`
        ),
      freshlyListed: async (model) => {
        const listed = (await freshlyListsModel?.(sessionId, model)) === true
        // A Stop while the catalog answered withdraws the send, which must not be resent.
        fallback.throwIfWithdrawn()
        return listed
      }
    }
  }

  admitted(
    sessionId: string,
    options: Pick<AcpStructuredOptions, 'appliedInput' | 'currentModel'>
  ): void {
    // What the child runs, not what the send asked for: mail joining a turn skips its model.
    const model = options.appliedInput.get('model') ?? options.currentModel()
    if (model !== undefined) {
      this.claimed.delete(`${sessionId}:model:${model}`)
    }
  }

  clear(): void {
    this.claimed.clear()
  }

  private claim(sessionId: string, key: string): boolean {
    const claim = `${sessionId}:${key}`
    if (this.claimed.has(claim)) {
      return false
    }
    this.claimed.set(claim, true)
    this.retire(sessionId)
    return true
  }
}
