import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect, useNavigation } from 'expo-router'
import { buildIsAtFault } from '../mobile-web-shell/app-page/use-page-recovery'
import type { AppPageGeneration } from '../mobile-web-shell/app-page/app-page-generation'
import { askPagesAgain } from '../mobile-web-shell/session/app-resume-rounds'
import { currentHomeTab } from '../navigation/restore/launch-place-session'
import {
  beginHomePageSwap,
  cancelHomePageSwap,
  endHomePageSwap,
  homePageDrawn,
  homePageRefused
} from './home-launch'

export type HomePage = { readonly page: AppPageGeneration; readonly tab: string | null }

// A shorter trip away should come back to Home exactly as it was left, scroll and all.
const AWAY_MS = 5 * 60_000

// Long enough for the new page's rows to be in, so the change shows as nothing at all.
const FILL_IN_MS = 1_000

/**
 * Moves Home onto a newer page when the user comes back after a while, for a phone whose app is rarely
 * restarted. The new page draws behind the one in view and replaces it only if nothing was started meanwhile.
 */
export function useHomePageSwap(onSwapped: (next: HomePage) => void) {
  const navigation = useNavigation()
  const [incoming, setIncoming] = useState<HomePage | null>(null)
  const longAway = useRef(false)
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const askedToSwap = useRef(false)
  // The swap is one for the whole app, so Home going away must give it back.
  const mounted = useRef(false)
  const swapping = useRef(false)

  useEffect(() => {
    mounted.current = true
    let leftAt: number | null = null
    const change = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        leftAt = Date.now()
      } else if (state === 'active' && leftAt !== null) {
        longAway.current = Date.now() - leftAt >= AWAY_MS
        leftAt = null
      }
    })
    return () => {
      change.remove()
      clearTimeout(settle.current)
      mounted.current = false
      if (swapping.current) {
        swapping.current = false
        cancelHomePageSwap()
      }
    }
  }, [])

  // Back in the app but in a chat: Home is asked once it is in view again.
  useFocusEffect(
    useCallback(() => {
      if (longAway.current) {
        askPagesAgain('')
      }
    }, [])
  )

  const drop = (end: () => void): void => {
    clearTimeout(settle.current)
    askedToSwap.current = false
    swapping.current = false
    end()
    setIncoming(null)
  }

  return {
    incoming,
    /** The shown page's answer: first to coming back, then to being asked again once `incoming` is drawn. */
    onSwapSafe: (safe: boolean): void => {
      if (incoming !== null) {
        // The new page was drawn on the tab that was open then.
        if (!safe || currentHomeTab() !== incoming.tab || !navigation.isFocused()) {
          drop(cancelHomePageSwap)
        } else if (askedToSwap.current) {
          askedToSwap.current = false
          swapping.current = false
          endHomePageSwap(incoming.page)
          setIncoming(null)
          onSwapped(incoming)
        }
        return
      }
      if (!safe || !longAway.current || !navigation.isFocused()) {
        return
      }
      longAway.current = false
      void beginHomePageSwap().then((page) => {
        if (page === null) {
          return
        }
        if (!mounted.current) {
          cancelHomePageSwap()
          return
        }
        swapping.current = true
        setIncoming({ page, tab: currentHomeTab() })
      })
    },
    onIncomingPainted: (): void => {
      if (incoming === null) {
        return
      }
      homePageDrawn(incoming.page.buildId)
      clearTimeout(settle.current)
      settle.current = setTimeout(() => {
        askedToSwap.current = true
        askPagesAgain('')
      }, FILL_IN_MS)
    },
    onIncomingFailed: (reason: string): void => {
      console.warn('[home] a newer page could not draw Home; keeping this one', { reason })
      if (incoming !== null && buildIsAtFault(reason)) {
        homePageRefused(incoming.page.buildId)
      }
      drop(() => endHomePageSwap(null))
    }
  }
}
