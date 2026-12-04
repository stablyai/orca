import type { WebContents } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type SenderState = {
  connectionId: string
  sender: WebContents
  subscriptions: Map<string, AbortController>
  /** Unary calls that hold work while they wait (a bot's Tools check), aborted with the document. */
  requests: Set<AbortController>
}

type CleanupRuntime = Pick<OrcaRuntimeService, 'cleanupSubscriptionsForConnection'>

export class DesktopRuntimeSenderLifecycle {
  private readonly senders = new Map<number, SenderState>()
  private nextConnectionGeneration = 1

  constructor(private readonly runtime: CleanupRuntime) {}

  connectionIdFor(sender: WebContents): string {
    return this.stateFor(sender).connectionId
  }

  subscriptionsFor(sender: WebContents): Map<string, AbortController> {
    return this.stateFor(sender).subscriptions
  }

  /**
   * A signal that aborts when this sender's current document goes (navigate, reload, crash or
   * close), for a unary call that holds work while it waits. Taken before the call's async setup,
   * so a document gone meanwhile aborts it too; `done` forgets it once the call answers.
   */
  requestSignalFor(sender: WebContents): { signal: AbortSignal; done: () => void } {
    const state = this.stateFor(sender)
    const controller = new AbortController()
    state.requests.add(controller)
    return { signal: controller.signal, done: () => state.requests.delete(controller) }
  }

  existingSubscriptionsFor(sender: WebContents): Map<string, AbortController> | null {
    const state = this.senders.get(sender.id)
    return state?.sender === sender ? state.subscriptions : null
  }

  private stateFor(sender: WebContents): SenderState {
    const existing = this.senders.get(sender.id)
    if (existing?.sender === sender) {
      return existing
    }
    if (existing) {
      this.retire(existing, true)
    }
    const state: SenderState = {
      connectionId: this.mintConnectionId(sender.id),
      sender,
      subscriptions: new Map(),
      requests: new Set()
    }
    this.senders.set(sender.id, state)
    const retireDocument = (): void => this.retire(state, false)
    sender.on('did-navigate', retireDocument)
    sender.on('render-process-gone', retireDocument)
    sender.once('destroyed', () => this.retire(state, true))
    return state
  }

  private retire(state: SenderState, destroyed: boolean): void {
    if (this.senders.get(state.sender.id) !== state) {
      return
    }
    const retiredConnectionId = state.connectionId
    if (destroyed) {
      this.senders.delete(state.sender.id)
    } else {
      state.connectionId = this.mintConnectionId(state.sender.id)
    }
    for (const controller of [...state.subscriptions.values(), ...state.requests]) {
      controller.abort()
    }
    state.subscriptions.clear()
    state.requests.clear()
    this.runtime.cleanupSubscriptionsForConnection(retiredConnectionId)
  }

  private mintConnectionId(senderId: number): string {
    return `desktop-renderer:${senderId}:${this.nextConnectionGeneration++}`
  }
}
