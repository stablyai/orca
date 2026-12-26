import { isOrcaContextTitle as opensWithOrcaContext } from '../../native-chat/conversation-naming/orca-context-title'
import { OrderedAvailability } from './acp-history-ordered-availability'
import { acpWordsDigest, type AcpNativeTurn } from './acp-history-turn-content'

/** Chat-sent turns that can be named only by their words: they saved no output and nothing else claimed them. */
export class AcpUnansweredTurns {
  private readonly byDigest = new Map<string, OrderedAvailability>()
  /** Longest first, so a prompt is never taken for a shorter one it ends with. */
  private readonly lengths: number[]

  constructor(
    natives: readonly AcpNativeTurn[],
    claimed: ReadonlySet<number>,
    private readonly check: () => void
  ) {
    const ranksByDigest = new Map<string, number[]>()
    const lengths = new Set<number>()
    for (const [index, { output, words }] of natives.entries()) {
      check()
      if (!output && words !== null && !claimed.has(index)) {
        const ranks = ranksByDigest.get(words.digest) ?? []
        ranks.push(index)
        ranksByDigest.set(words.digest, ranks)
        lengths.add(words.length)
      }
    }
    for (const [digest, ranks] of ranksByDigest) {
      check()
      this.byDigest.set(digest, new OrderedAvailability(ranks, check))
    }
    this.lengths = [...lengths].toSorted((a, b) => b - a)
  }

  /** Claims the first turn between `floor` and `ceiling` that sent `prompt`. */
  claim(prompt: string, floor: number, ceiling: number): number | undefined {
    for (const digest of this.sentAs(prompt)) {
      const group = this.byDigest.get(digest)
      const next = group?.after(floor)
      if (group && next && next.value < ceiling) {
        group.set(next.index, false)
        return next.value
      }
    }
    return undefined
  }

  /** The agent got the person's words after any context Orca put ahead of them. */
  private *sentAs(prompt: string): Generator<string> {
    yield acpWordsDigest(prompt)
    if (!opensWithOrcaContext(prompt)) {
      return
    }
    for (const length of this.lengths) {
      this.check()
      const start = prompt.length - length
      if (start > 0 && prompt[start - 1] === '\n') {
        yield acpWordsDigest(prompt.slice(start))
      }
    }
  }
}
