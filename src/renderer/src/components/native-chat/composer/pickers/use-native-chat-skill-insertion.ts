import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

type InsertSkill = NonNullable<NativeChatComposerHandle['insertSkill']>

const SKILL_LIST_WAIT_MS = 2_000

/**
 * A chat reads its skills when the menu opens, so a skill it does not list yet waits for that read.
 * `placeSkill` changes whenever the list does; `setAsks` counts the skills waiting for it.
 */
export function useNativeChatSkillInsertion(
  placeSkill: (name: string, lastTry: boolean) => Awaited<ReturnType<InsertSkill>>,
  setAsks: Dispatch<SetStateAction<number>>
): InsertSkill {
  const place = useLatestHandler(placeSkill)
  const waiting = useRef(new Set<() => void>())
  useEffect(() => {
    // Why later: the editor renders a pill with flushSync, which an effect may not call.
    queueMicrotask(() => waiting.current.forEach((retry) => retry()))
  }, [placeSkill])

  return useCallback(
    (name, stillWanted) => {
      const placed = place(name, false)
      if (placed) {
        return Promise.resolve(placed)
      }
      setAsks((asks) => asks + 1)
      return new Promise((resolve) => {
        const attempt = (lastTry: boolean): void => {
          const wanted = stillWanted()
          const inserted = wanted ? place(name, lastTry) : null
          if (inserted || !wanted || lastTry) {
            clearTimeout(deadline)
            waiting.current.delete(retry)
            setAsks((asks) => asks - 1)
            resolve(inserted)
          }
        }
        const retry = (): void => attempt(false)
        const deadline = setTimeout(() => attempt(true), SKILL_LIST_WAIT_MS)
        waiting.current.add(retry)
      })
    },
    [place, setAsks]
  )
}
