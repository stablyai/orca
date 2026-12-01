// A pick-several line's checked rows, kept beside the comment box rather than typed into it: the box
// holds only your own words, and an answer is the checked rows then those words, as one reply. Kept
// per line id (`<askId>:<index>`), so they outlast a switch to another line and reach the box's Enter.
import { useState } from 'react'
import {
  botItemPicksText,
  botItemSplitMultiAnswer,
  type BotItemDecision,
  type BotItemQuestionShape
} from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswer,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemCommentSkill } from '../../../../../shared/bots/bot-items'

type Checks = ReadonlySet<string> | undefined

export type BotItemLineChecks = {
  /** The line's rows as checked here; undefined until changed, when its held answer's rows show. */
  of: (id: string) => Checks
  set: (id: string, update: Checks | ((previous: Checks) => Checks)) => void
}

const NONE: ReadonlyMap<string, ReadonlySet<string>> = new Map()

export function useBotItemLineChecks(): BotItemLineChecks {
  const [checks, setChecks] = useState(NONE)
  return {
    of: (id) => checks.get(id),
    set: (id, update) =>
      setChecks((previous) => {
        const next = typeof update === 'function' ? update(previous.get(id)) : update
        if (next === previous.get(id)) {
          return previous
        }
        const map = new Map(previous)
        if (next) {
          map.set(id, next)
        } else {
          map.delete(id)
        }
        return map
      })
  }
}

/** Own words, images and skills: what an answer carries past its checked rows. */
export type BotItemAnswerRest = {
  words: string
  images: readonly string[]
  skills: readonly BotItemCommentSkill[]
}

/** A held pick-several answer split into its checked rows and the rest it carries. */
export function botItemSplitHeldMulti(
  decision: BotItemDecision,
  held: BotItemHeldAnswer | null | undefined
): { labels: ReadonlySet<string>; rest: BotItemAnswerRest } {
  const { labels, other } = botItemSplitMultiAnswer(decision.replies, held?.words ?? '')
  return { labels, rest: { words: other, images: held?.images ?? [], skills: held?.skills ?? [] } }
}

/** Checked rows, then the rest's words, with its images and skills; null when it has none of them. */
export function botItemJoinMulti(
  decision: BotItemDecision,
  labels: ReadonlySet<string>,
  rest: BotItemAnswerRest
): BotItemHeldAnswer | null {
  const answer = botItemHeldAnswer(
    botItemPicksText(decision.replies, labels, rest.words),
    rest.images,
    rest.skills
  )
  return answer.words ? answer : null
}

/** The same words, images and skills: holding it again changes nothing. */
export function botItemSameHeldAnswer(
  held: BotItemHeldAnswer | null | undefined,
  next: BotItemHeldAnswer
): boolean {
  return (
    held?.words === next.words &&
    held.images.join('\n') === next.images.join('\n') &&
    held.skills.map((skill) => skill.path).join('\n') ===
      next.skills.map((skill) => skill.path).join('\n')
  )
}

/** The steps' pick-several answers: checked rows kept here per line, seeded from a held answer when the
 *  box takes its line, and joined before the box's words, or the held rest, wherever an answer goes. */
export function useBotItemMultiAnswers(
  askId: string,
  shape: BotItemQuestionShape,
  held: readonly (BotItemHeldAnswer | null)[]
) {
  const checks = useBotItemLineChecks()
  const id = (index: number): string => `${askId}:${index}`
  const split = (index: number) => botItemSplitHeldMulti(shape.decisions[index]!, held[index])
  /** Its rows as checked here (else `labels`), then `rest`; undefined off a pick-several line or with
   *  no rows to go by; null when it has nothing. */
  const join = (index: number, rest: BotItemAnswerRest, labels?: ReadonlySet<string>) => {
    const decision = shape.decisions[index]
    const checked = checks.of(id(index)) ?? labels
    return decision?.multi && checked ? botItemJoinMulti(decision, checked, rest) : undefined
  }
  return {
    checks,
    clear: (index: number) => checks.set(id(index), undefined),
    /** The box takes the line: its held rows stay checked beside the box. */
    seed: (index: number) => {
      if (shape.decisions[index]?.multi && held[index] && !checks.of(id(index))) {
        checks.set(id(index), split(index).labels)
      }
    },
    /** `picks` as the card shows them: each open line's rows as checked here, its held rest kept. */
    shown: (picks: readonly (BotItemHeldAnswer | null)[], lines: readonly number[]) =>
      picks.map((pick, at) => {
        const checked = lines.includes(at) ? join(at, split(at).rest) : undefined
        return checked === undefined ? pick : checked
      }),
    /** The box's Enter on a line: its rows as checked (else as held), then the box's words. */
    fromBox: (line: number, typed: BotItemHeldAnswer, text: string) =>
      join(line, { words: text, images: typed.images, skills: typed.skills }, split(line).labels) ??
      typed,
    /** The one question's answer from the box: its checked rows lead when it picks several. */
    one: (ask: BotItemQuestionShape, lineId: string, text: string): string => {
      const decision = ask.decisions.length === 1 ? ask.decisions[0] : undefined
      if (!decision?.multi) {
        return text
      }
      const words = botItemPicksText(decision.replies, checks.of(lineId) ?? new Set(), text)
      checks.set(lineId, undefined)
      return words
    }
  }
}
