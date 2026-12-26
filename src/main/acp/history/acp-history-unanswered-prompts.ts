import {
  isAntigravityOrcaContextPrefix as isOrcaContext,
  stripAntigravityOrcaContextPrefix as withoutOrcaContext
} from '../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { isOrcaContextTitle as opensWithOrcaContext } from '../../native-chat/conversation-naming/orca-context-title'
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
    natives: readonly AcpNativeTurn[],
    followups: ReadonlyMap<string, readonly { words: AcpPromptWords }[]>,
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
    for (const digest of this.sentAs(prompt)) {
      const group = this.byDigest.get(digest)
      const next = group?.after(floor * 2)
      if (group && next && next.value < ceiling * 2) {
        group.set(next.index, false)
        return Math.floor(next.value / 2)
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
    // Some context doesn't say where it ends, so the words may start on any line after it.
    const openEnded = opensWithOrcaContext(withoutOrcaContext(prompt))
    for (const length of this.lengths) {
      this.check()
      const start = prompt.length - length
      if (start > 0 && prompt[start - 1] === '\n' && (openEnded || isOrcaContext(prompt, start))) {
        yield acpWordsDigest(prompt.slice(start))
      }
    }
  }
}
