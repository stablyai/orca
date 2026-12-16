// One platform callback, one turn: a re-push of a callback already in flight or already answered wakes
// nothing, and one whose handling failed stays unseen so the platform's next push can try again.
import type { WeComStateStore } from './wecom-state-store'

export type WeComCallbackAdmissionDeps = {
  stateStore: WeComStateStore
  now?: () => number
}

export class WeComCallbackAdmission {
  private readonly deps: WeComCallbackAdmissionDeps
  private readonly now: () => number
  private readonly inFlight = new Set<string>()

  constructor(deps: WeComCallbackAdmissionDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  /** Runs `handle` once per callback; true when this call is the one that ran it. */
  accept(params: { wecomBotId: string; msgid: string }, handle: () => Promise<void>): boolean {
    const key = `${params.wecomBotId}\0${params.msgid}`
    if (this.inFlight.has(key)) {
      return false
    }
    if (this.deps.stateStore.hasSeenMessage(params.wecomBotId, params.msgid, this.now())) {
      return false
    }
    this.inFlight.add(key)
    void handle()
      .then(() => {
        this.deps.stateStore.markMessageSeen(params.wecomBotId, params.msgid, this.now())
      })
      .catch(() => undefined)
      .finally(() => {
        this.inFlight.delete(key)
      })
    return true
  }
}
