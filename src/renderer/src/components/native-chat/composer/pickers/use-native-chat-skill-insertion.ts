import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

type InsertSkill = NonNullable<NativeChatComposerHandle['insertSkill']>

export const SKILL_LIST_WAIT_MS = 2_000

/** Runs `attempt` on every change of the list until it returns true, and once more, as the last, at
 *  the deadline. The returned function gives up. */
export type NativeChatSkillListWait = (
  attempt: (last: boolean) => boolean,
  deadlineMs: number
) => () => void

/**
 * A chat reads its skills when the menu opens, so a skill it does not list yet waits for that read.
 * `list` changes whenever the list does; `setAsks` counts the skills waiting for it.
 */
export function useNativeChatSkillListWait(
  list: unknown,
  setAsks: Dispatch<SetStateAction<number>>
): NativeChatSkillListWait {
  const waiting = useRef(new Set<() => void>())
  useEffect(() => {
    // Why later: the editor renders a pill with flushSync, which an effect may not call.
    queueMicrotask(() => waiting.current.forEach((retry) => retry()))
  }, [list])

  return useCallback(
    (attempt, deadlineMs) => {
      const stop = (): void => {
        if (waiting.current.delete(retry)) {
          clearTimeout(deadline)
          setAsks((asks) => asks - 1)
        }
      }
      const step = (last: boolean): void => {
        if (attempt(last) || last) {
          stop()
        }
      }
      const retry = (): void => step(false)
      const deadline = setTimeout(() => step(true), deadlineMs)
      waiting.current.add(retry)
      setAsks((asks) => asks + 1)
      return stop
    },
    [setAsks]
  )
}

export function useNativeChatSkillInsertion(
  placeSkill: (name: string, lastTry: boolean) => Awaited<ReturnType<InsertSkill>>,
  waitForList: NativeChatSkillListWait
): InsertSkill {
  const place = useLatestHandler(placeSkill)
  return useCallback(
    (name, stillWanted) => {
      const placed = place(name, false)
      if (placed) {
        return Promise.resolve(placed)
      }
      return new Promise((resolve) => {
        waitForList((last) => {
          const wanted = stillWanted()
          const inserted = wanted ? place(name, last) : null
          const done = inserted !== null || !wanted || last
          if (done) {
            resolve(inserted)
          }
          return done
        }, SKILL_LIST_WAIT_MS)
      })
    },
    [place, waitForList]
  )
}
