// Which settings a bot's tool check ran under (the host's opaque `checkBasis`), so a check from
// before a Codex Arguments change is never shown, and only that bot's readers check again.
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { notifyToolReaders } from './bot-tools-revision'
import type { BotToolsView, Check } from './bot-tool-checks-view'

/** Bumped per bot when its reads are dropped, so only that bot's readers read and check again. */
const dropped = new Map<string, number>()

export const droppedOf = (key: string): number => dropped.get(key) ?? 0

/** Tells the bot's readers (and only theirs) that its reads went. */
export function markDropped(key: string): void {
  dropped.set(key, droppedOf(key) + 1)
  notifyToolReaders()
}

/** A check answered under settings other than the tools' read: never shown, and read again. */
export class StaleCheck extends Error {}

/** The tools, read again, name other settings than the read's checks ran under. */
export const basisMoved = (
  readBasis: string | null | undefined,
  nextBasis: string | undefined
): boolean => readBasis !== undefined && (nextBasis ?? null) !== readBasis

/** A check's answer names other settings than the tools' read (an older host names none). */
export const answeredUnderOther = (
  readBasis: string | null | undefined,
  answerBasis: string | undefined
): boolean => answerBasis !== undefined && Boolean(readBasis) && answerBasis !== readBasis

type BasisRead = { tools: Promise<{ checkBasis?: string }>; basis?: string | null }

/** Keeps the settings the read's tools name, which its checks then run under. */
export function rememberBasis(read: BasisRead): void {
  void read.tools.then(
    (tools) => {
      read.basis ??= tools.checkBasis ?? null
    },
    () => {}
  )
}

/** A check's problems, unless it ran under other settings than `read`'s: then `drop` the read
 *  and throw StaleCheck, so the answer is never shown and the bot checks again. */
export function problemsUnder<P>(
  answer: { problems: P; checkBasis?: string },
  read: BasisRead,
  drop: () => void
): P {
  if (answeredUnderOther(read.basis, answer.checkBasis)) {
    drop()
    throw new StaleCheck()
  }
  return answer.problems
}

/**
 * For the reads kept in `reads`: `invalidate` drops one (stopping its unfinished checks) so its
 * readers alone read again; `droppedForBasis` does so when its tools, read again, name other
 * settings, and says whether the read is no longer current.
 */
export function basisDrops<R extends BasisRead>(
  reads: Map<string, R>,
  stop: (read: R) => void
): {
  invalidate: (key: string, read: R) => void
  droppedForBasis: (key: string, read: R, next: { checkBasis?: string }) => boolean
} {
  const invalidate = (key: string, read: R): void => {
    if (reads.get(key) === read) {
      reads.delete(key)
      stop(read)
      markDropped(key)
    }
  }
  return {
    invalidate,
    droppedForBasis: (key, read, next) => {
      if (reads.get(key) === read && basisMoved(read.basis, next.checkBasis)) {
        invalidate(key, read)
      }
      return reads.get(key) !== read
    }
  }
}

/**
 * Once `key`'s reads are dropped (its tools name other settings), the problems the view shows came
 * from a check under the old ones: its covered tools go back to unconfirmed until checked again.
 */
export function useUnconfirmedOnDrop(
  key: string | null,
  dropCount: number,
  shownCheck: RefObject<Check | null>,
  setView: Dispatch<SetStateAction<BotToolsView>>
): void {
  const shown = useRef<{ key: string | null; dropped: number } | null>(null)
  useEffect(() => {
    if (shown.current?.key === key && shown.current.dropped !== dropCount) {
      const checkedTools = shownCheck.current?.checkedTools
      setView((view) =>
        view.status === 'ready'
          ? {
              ...view,
              problems: Object.fromEntries(
                ('own' in view.tools ? view.tools.own : [])
                  .filter(
                    (tool) =>
                      !tool.keyMissing &&
                      (checkedTools?.has(tool.name) || Object.hasOwn(view.problems, tool.name))
                  )
                  .map((tool) => [tool.name, { kind: 'unconfirmed' as const }])
              )
            }
          : view
      )
    }
    shown.current = { key, dropped: dropCount }
  }, [key, dropCount, shownCheck, setView])
}
