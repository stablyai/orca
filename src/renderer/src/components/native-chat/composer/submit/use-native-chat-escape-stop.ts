import { useCallback, useEffect, useState } from 'react'

const ESCAPE_STOP_ARMED_MS = 2000

/** While a turn can be stopped, the first Escape arms Stop and a second one within the window stops it. */
export function useNativeChatEscapeStop(args: {
  canStop: boolean
  /** The chat and turn a press arms; a press never carries over to another. */
  turnKey: string
  interrupt: () => void
}): { escapeStopArmed: boolean; pressEscape: () => void } {
  const { canStop, turnKey, interrupt } = args
  const [armedTurn, setArmedTurn] = useState<string | null>(null)
  const escapeStopArmed = canStop && armedTurn === turnKey
  useEffect(() => {
    if (!escapeStopArmed) {
      return
    }
    const disarm = () => setArmedTurn(null)
    const timer = setTimeout(disarm, ESCAPE_STOP_ARMED_MS)
    return () => {
      clearTimeout(timer)
      disarm()
    }
  }, [escapeStopArmed])
  const pressEscape = useCallback(() => {
    if (canStop && !escapeStopArmed) {
      setArmedTurn(turnKey)
      return
    }
    setArmedTurn(null)
    interrupt()
  }, [canStop, escapeStopArmed, interrupt, turnKey])
  return { escapeStopArmed, pressEscape }
}
