const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'

type SessionFocusState = {
  clean: boolean
  epoch: number
  inFlight: number
}

export type DaemonFocusEpochToken = {
  readonly connectionEpoch: number
  readonly sessionEpoch: number
  readonly state: SessionFocusState
}

/** Tracks per-session daemon focus state so mobile input skips redundant `claimFocus` RPCs. */
export class DaemonPtyFocusTracker {
  private connectionEpoch = 0
  private nextSessionEpoch = 0
  private readonly sessions = new Map<string, SessionFocusState>()

  isClean(id: string): boolean {
    return this.sessions.get(id)?.clean === true
  }

  captureEpoch(id: string): DaemonFocusEpochToken {
    const state = this.getOrCreate(id)
    return { connectionEpoch: this.connectionEpoch, sessionEpoch: state.epoch, state }
  }

  releaseEpoch(id: string, token: DaemonFocusEpochToken): void {
    if (this.sessions.get(id) === token.state && !token.state.clean && token.state.inFlight === 0) {
      this.sessions.delete(id)
    }
  }

  invalidate(id: string): void {
    const state = this.sessions.get(id)
    if (!state) {
      return
    }
    state.clean = false
    state.epoch = ++this.nextSessionEpoch
    if (state.inFlight === 0) {
      this.sessions.delete(id)
    }
  }

  markClean(id: string, token: DaemonFocusEpochToken): void {
    if (
      this.sessions.get(id) === token.state &&
      this.connectionEpoch === token.connectionEpoch &&
      token.state.epoch === token.sessionEpoch &&
      token.state.inFlight === 0
    ) {
      token.state.clean = true
    }
  }

  beginPreparation(id: string): DaemonFocusEpochToken {
    const state = this.getOrCreate(id)
    state.inFlight += 1
    return { connectionEpoch: this.connectionEpoch, sessionEpoch: state.epoch, state }
  }

  finishPreparation(id: string, token: DaemonFocusEpochToken, succeeded: boolean): void {
    token.state.inFlight = Math.max(0, token.state.inFlight - 1)
    if (this.sessions.get(id) !== token.state || this.connectionEpoch !== token.connectionEpoch) {
      return
    }
    if (succeeded && token.state.epoch === token.sessionEpoch && token.state.inFlight === 0) {
      token.state.clean = true
    } else if (!token.state.clean && token.state.inFlight === 0) {
      this.sessions.delete(id)
    }
  }

  /** Invalidates on trailing focus-out; returns a token to confirm focus-in once the write succeeds. */
  observeWrite(id: string, data: string): DaemonFocusEpochToken | undefined {
    if (!data.includes('\x1b[')) {
      return undefined
    }
    const focusOutAt = data.lastIndexOf(FOCUS_OUT)
    const focusInAt = data.lastIndexOf(FOCUS_IN)
    if (focusOutAt > focusInAt) {
      this.invalidate(id)
      return undefined
    }
    return focusInAt > focusOutAt ? this.captureEpoch(id) : undefined
  }

  forget(id: string): void {
    this.sessions.delete(id)
  }

  async trackCreateOrAttach<T extends { isNew: boolean; agentSessionEnsure?: unknown }>(
    requestedSessionId: string,
    run: () => Promise<T>
  ): Promise<T> {
    const token = this.captureEpoch(requestedSessionId)
    let created: T
    try {
      created = await run()
    } catch (error) {
      this.releaseEpoch(requestedSessionId, token)
      throw error
    }
    const ensure = created.agentSessionEnsure
    const owner =
      typeof ensure === 'object' && ensure !== null && 'owner' in ensure ? ensure.owner : undefined
    const claimedPtyId =
      typeof owner === 'object' &&
      owner !== null &&
      'ptyId' in owner &&
      typeof owner.ptyId === 'string'
        ? owner.ptyId
        : undefined
    if (ensure !== undefined && claimedPtyId === undefined) {
      this.releaseEpoch(requestedSessionId, token)
      return created
    }
    const sessionId = claimedPtyId ?? requestedSessionId
    if (created.isNew && sessionId === requestedSessionId) {
      this.markClean(sessionId, token)
    } else {
      this.releaseEpoch(requestedSessionId, token)
      this.invalidate(sessionId)
    }
    return created
  }

  reset(): void {
    this.connectionEpoch += 1
    this.sessions.clear()
  }

  private getOrCreate(id: string): SessionFocusState {
    let state = this.sessions.get(id)
    if (!state) {
      state = { clean: false, epoch: ++this.nextSessionEpoch, inFlight: 0 }
      this.sessions.set(id, state)
    }
    return state
  }
}
