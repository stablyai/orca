const REQUEST_CLOSE = '</USER_REQUEST>'
const MAX_TAIL_CHARS = 16_384
const REPEATED_CLOSES = 5

/** Bounds a provider's output after it enters a known Antigravity wrapper loop. */
export class AcpOutputLoopGuard {
  private readonly tails = new Map<string, string>()
  private readonly tripped = new Set<string>()

  observe(turn: string | undefined, channel: 'assistant' | 'reasoning', text: string): boolean {
    if (!turn || channel !== 'assistant' || this.tripped.has(turn)) return false
    const tail = `${this.tails.get(turn) ?? ''}${text}`.slice(-MAX_TAIL_CHARS)
    this.tails.set(turn, tail)
    const repeated = new RegExp(
      `NO_REPLY[\\s\\S]{0,128}?(?:${REQUEST_CLOSE}\\s*){${REPEATED_CLOSES},}`
    )
    if (!repeated.test(tail)) return false
    this.tripped.add(turn)
    return true
  }

  end(turn: string): void {
    this.tails.delete(turn)
    this.tripped.delete(turn)
  }

  dispose(): void {
    this.tails.clear()
    this.tripped.clear()
  }
}
