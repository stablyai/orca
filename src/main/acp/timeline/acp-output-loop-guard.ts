const QUIET_MARKER = 'NO_REPLY'
const REQUEST_CLOSE = '</USER_REQUEST>'
const REQUEST_CLOSE_LENGTH = REQUEST_CLOSE.length
const QUIET_MARKER_LENGTH = QUIET_MARKER.length
const MAX_MARKER_GAP = 128
const REPEATED_CLOSES = 5
const WHITESPACE = /\s/

type LoopState = {
  candidate: boolean
  markerCarry: string
  pending: string
  closeCount: number
}

export type AcpOutputLoopObservation = {
  suppressed: boolean
  newlyTripped: boolean
}

/** Bounds a provider's output after it enters a known Antigravity wrapper loop. */
export class AcpOutputLoopGuard {
  private readonly states = new Map<string, LoopState>()

  observe(
    turn: string | undefined,
    channel: 'assistant' | 'reasoning',
    text: string
  ): AcpOutputLoopObservation {
    if (!turn || channel !== 'assistant') {
      return { suppressed: false, newlyTripped: false }
    }
    const state = this.states.get(turn) ?? {
      candidate: false,
      markerCarry: '',
      pending: '',
      closeCount: 0
    }
    this.states.set(turn, state)
    if (state.closeCount >= REPEATED_CLOSES) {
      return { suppressed: true, newlyTripped: false }
    }
    if (!state.candidate) {
      const combined = state.markerCarry + text
      const marker = combined.indexOf(QUIET_MARKER)
      if (marker === -1) {
        state.markerCarry = combined.slice(-(QUIET_MARKER_LENGTH - 1))
        return { suppressed: false, newlyTripped: false }
      }
      state.candidate = true
      state.pending = combined.slice(marker + QUIET_MARKER_LENGTH)
      state.markerCarry = ''
    } else {
      state.pending += text
    }

    const tripped = this.consume(state)
    return { suppressed: tripped, newlyTripped: tripped }
  }

  end(turn: string): void {
    this.states.delete(turn)
  }

  dispose(): void {
    this.states.clear()
  }

  private consume(state: LoopState): boolean {
    if (state.closeCount === 0) {
      const close = state.pending.indexOf(REQUEST_CLOSE)
      if (close === -1) {
        if (state.pending.length > MAX_MARKER_GAP) {
          this.resetCandidate(state)
        }
        return false
      }
      if (close > MAX_MARKER_GAP) {
        this.resetCandidate(state)
        return false
      }
      state.pending = state.pending.slice(close + REQUEST_CLOSE_LENGTH)
      state.closeCount = 1
    }
    while (state.closeCount < REPEATED_CLOSES) {
      let index = 0
      while (index < state.pending.length && WHITESPACE.test(state.pending[index]!)) {
        index++
      }
      if (!state.pending.startsWith(REQUEST_CLOSE, index)) {
        state.pending = state.pending.slice(index)
        return false
      }
      state.pending = state.pending.slice(index + REQUEST_CLOSE_LENGTH)
      state.closeCount++
    }
    return true
  }

  private resetCandidate(state: LoopState): void {
    state.candidate = false
    state.pending = ''
    state.closeCount = 0
    state.markerCarry = ''
  }
}
