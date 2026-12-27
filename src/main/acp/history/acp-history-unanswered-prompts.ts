import {
  isAntigravityOrcaContextPrefix as isOrcaContext,
  stripAntigravityOrcaContextPrefix as stripOrcaContext
} from '../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { OrderedAvailability } from './acp-history-ordered-availability'
import { acpWordsDigest, type AcpNativeTurn, type AcpPromptWords } from './acp-history-turn-content'

/**
 * Chat-sent prompts that can be named only by their words: those that opened a turn with no saved
 * output and no other claim, and those sent while a turn ran.
 */
export class AcpUnansweredPrompts {
  /** Places by digest: twice its turn's index for an opener, one more for what was sent into it. */
  private readonly byDigest = new Map<string, OrderedAvailability>()
  /** Longest first, so a prompt is never taken for a shorter one it ends with. */
  private readonly lengths: number[]

  constructor(
    private readonly natives: readonly AcpNativeTurn[],
    private readonly followups: ReadonlyMap<string, readonly { words: AcpPromptWords }[]>,
    claimed: ReadonlySet<number>,
    private readonly check: () => void
  ) {
    const placesByDigest = new Map<string, number[]>()
    const lengths = new Set<number>()
    const add = ({ digest, length }: AcpPromptWords, place: number): void => {
      check()
      const places = placesByDigest.get(digest) ?? []
      places.push(place)
      placesByDigest.set(digest, places)
      lengths.add(length)
    }
    for (const [index, { itemId, output, words }] of natives.entries()) {
      check()
      if (!output && words !== null && !claimed.has(index)) {
        add(words, index * 2)
      }
      for (const followup of followups.get(itemId) ?? []) {
        add(followup.words, index * 2 + 1)
      }
    }
    for (const [digest, places] of placesByDigest) {
      check()
      this.byDigest.set(digest, new OrderedAvailability(places, check))
    }
    this.lengths = [...lengths].toSorted((a, b) => b - a)
  }

  /** Claims `prompt` in the first turn it can be: sent into `floor`, or in one before `ceiling`. */
  claim(prompt: string, floor: number, ceiling: number): number | undefined {
    return this.take(this.sentAs(prompt, this.lengths), floor * 2, ceiling * 2)
  }

  /** Uses up `prompt` in turn `index`, where its answer places it, so no other prompt can claim it. */
  settle(prompt: string, index: number): void {
    const { itemId, words } = this.natives[index]
    const sent = [words, ...(this.followups.get(itemId) ?? []).map((followup) => followup.words)]
    const digests = this.sentAs(
      prompt,
      sent.flatMap((held) => held?.length ?? [])
    )
    this.take(digests, index * 2 - 1, index * 2 + 2)
  }

  /** Whether `prompt` is what opened turn `index`. */
  opened(prompt: string, index: number): boolean {
    const { words } = this.natives[index]
    return words !== null && [...this.sentAs(prompt, [words.length])].includes(words.digest)
  }

  private take(digests: Iterable<string>, after: number, before: number): number | undefined {
    for (const digest of digests) {
      const group = this.byDigest.get(digest)
      const next = group?.after(after)
      if (group && next && next.value < before) {
        group.set(next.index, false)
        return Math.floor(next.value / 2)
      }
    }
    return undefined
  }

  /** Whole, or right after Orca's own context; one that doesn't say where it ends can't be told
   *  from words typed outside Orca, so it never matches. */
  private *sentAs(prompt: string, lengths: readonly number[]): Generator<string> {
    if (lengths.includes(prompt.length)) {
      yield acpWordsDigest(prompt)
    }
    // Few prompts open with context; the rest skip the walk over every length.
    if (stripOrcaContext(prompt) === prompt) {
      return
    }
    for (const length of lengths) {
      this.check()
      const start = prompt.length - length
      if (start > 0 && prompt[start - 1] === '\n' && isOrcaContext(prompt, start)) {
        yield acpWordsDigest(prompt.slice(start))
      }
    }
  }
}
