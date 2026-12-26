import { useFocusEffect } from 'expo-router'
import { useCallback, useRef } from 'react'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'

/** For an open the host answers late: a check taken at the tap that turns false once this screen
 *  blurs (another screen over it, or left) or unmounts, as the computer screen's list drops one. */
export function useStillShown(): () => () => boolean {
  const blurs = useRef(0)
  useFocusEffect(
    useCallback(
      () => () => {
        blurs.current += 1
      },
      []
    )
  )
  return useCallback(() => {
    const seen = blurs.current
    return () => blurs.current === seen
  }, [])
}

/** Home's bot open, in place of the computer's list, dropped once Home no longer shows, or once
 *  the caller's own `current` turns false. */
export function useOpenBotHomeWhileShown(): ReturnType<typeof useOpenBotHome> {
  const open = useOpenBotHome({ standalone: true })
  const stillShown = useStillShown()
  return useCallback(
    (place, bot, options) => {
      const shown = stillShown()
      const current = options?.current
      return open(place, bot, { ...options, current: () => shown() && current?.() !== false })
    },
    [open, stillShown]
  )
}
