import { useCallback } from 'react'
import { botLinkPublishGeneration, subscribeToPendingBotLink } from '../bots/links/pending-bot-link'
import { useAppScreenFocus, useAppScreenFocused } from '../navigation/use-app-screen-focus'

/** Tracks whether Home is focused and cancels pending bot opens on blur or new bot links. */
export function useHomeFocus(cancelBot: () => void): boolean {
  useAppScreenFocus(
    useCallback(() => {
      let generation = botLinkPublishGeneration()
      const unsubscribe = subscribeToPendingBotLink(() => {
        const latest = botLinkPublishGeneration()
        if (latest !== generation) {
          generation = latest
          cancelBot()
        }
      })
      return () => {
        unsubscribe()
        cancelBot()
      }
    }, [cancelBot])
  )
  return useAppScreenFocused()
}
