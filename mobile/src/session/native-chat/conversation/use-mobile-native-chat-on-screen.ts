import { useEffect, useState } from 'react'
import { useIsFocused } from 'expo-router'
import { useAppActive } from '../../../hooks/use-now'
import { RELAY_BACKGROUND_GRACE_MS } from '../../../transport/relay/mobile-relay-background-grace'

/**
 * Whether a shown chat is on screen: on the focused route, with the app in the foreground. Leaving
 * counts once it outlasts the link's own background grace, so a glance at Control Center, a sheet
 * over the chat or a quick app switch reopens nothing; coming back counts at once, and a chat never
 * on screen gets no grace.
 */
export function useMobileNativeChatOnScreen(shown: boolean): boolean {
  const routeFocused = useIsFocused()
  const appActive = useAppActive()
  const present = routeFocused && appActive
  const [away, setAway] = useState(!present)
  useEffect(() => {
    if (present) {
      setAway(false)
      return
    }
    const timer = setTimeout(() => setAway(true), RELAY_BACKGROUND_GRACE_MS)
    return () => clearTimeout(timer)
  }, [present])
  return shown && (present || !away)
}
