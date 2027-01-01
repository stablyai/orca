import { createContext, useContext, useLayoutEffect, useRef } from 'react'

/** What a second tap on this screen's open tab can do, in the order it came up. */
export type SecondTabTaps = Set<() => void>

export const SecondTabTapsContext = createContext<SecondTabTaps | null>(null)

/** Each tap steps back once: out of what opened last (a search, a page), and with nothing open to the top. */
export function answerSecondTabTap(taps: SecondTabTaps | undefined): void {
  Array.from(taps ?? []).at(-1)?.()
}

/** Answers a second tap on the tab this is under. Null leaves it to what is underneath. */
export function useSecondTabTap(answer: (() => void) | null): void {
  const taps = useContext(SecondTabTapsContext)
  const latest = useRef(answer)
  useLayoutEffect(() => {
    latest.current = answer
  })
  const answers = answer !== null
  useLayoutEffect(() => {
    if (!taps || !answers) {
      return undefined
    }
    const tap = () => latest.current?.()
    taps.add(tap)
    return () => {
      taps.delete(tap)
    }
  }, [taps, answers])
}
