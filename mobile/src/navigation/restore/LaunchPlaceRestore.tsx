import { useEffect, useEffectEvent } from 'react'
import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Linking from 'expo-linking'
import * as Notifications from 'expo-notifications'
import { useNavigationContainerRef, useRouter } from 'expo-router'
import { isSignInReturn } from '../../account/sign-in-page'
import { isConnectorReturnLink } from '../../bots/connectors/connector-return-link'
import { loadStoredHostProfiles, withoutOtherSignIns } from '../../host-catalog/host-metadata-store'
import { useOpenHostStackRoute } from '../use-open-host-stack-route'
import { appWindowInfo, isAllowedAppWindowRoute } from '../../platform/multi-window'
import {
  isAtHome,
  launchPlaceToRestore,
  placeHostId,
  placeSessionTarget,
  readLaunchPlace,
  type LaunchPlace,
  type PlaceNavigationState
} from './launch-place'
import {
  decideLaunchPlace,
  LAUNCH_PLACE_KEY,
  launchPlaceDecided,
  reopenPlaceStack,
  RESTORE_DEADLINE_MS,
  saveLaunchPlace,
  settleLaunchPlace,
  trackLaunchPlaceState
} from './launch-place-session'

// A restored screen that stays up this long did not close the app.
const SETTLE_MS = 5000

let started = false
const currentWindow = appWindowInfo()

// The dev client's launcher link names no screen, nor does coming back from a sign-in in the browser.
function namesScreen(url: string | null): boolean {
  if (url === null || isSignInReturn(url) || isConnectorReturnLink(url)) {
    return false
  }
  const target = url.replace(/^[a-z][a-z0-9+.-]*:\/*/i, '')
  return target !== '' && !target.startsWith('expo-development-client')
}

function openedByNotification(): boolean {
  try {
    return (
      Notifications.getLastNotificationResponse()?.actionIdentifier ===
      Notifications.DEFAULT_ACTION_IDENTIFIER
    )
  } catch {
    return false
  }
}

// iOS can launch the app in the background for a push, hours before anyone opens it.
function whenForeground(): Promise<void> {
  if (AppState.currentState !== 'background') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'background') {
        subscription.remove()
        resolve()
      }
    })
  })
}

/** Reopens the screen the app was closed on (the OS evicts it in the background), over Home so Back
 *  returns there, then keeps the stored place current. `stored` is the boot batch's read. */
export function LaunchPlaceRestore({ stored }: { stored: Promise<string | null> }): null {
  const container = useNavigationContainerRef()
  const router = useRouter()
  const openHostStackRoute = useOpenHostStackRoute(true, true)

  const reopen = useEffectEvent(({ href, stack }: LaunchPlace) => {
    if (href === null) {
      return
    }
    if (stack) {
      reopenPlaceStack(stack, href)
      router.push(stack.screen)
      return
    }
    const session = placeSessionTarget(href)
    if (session) {
      openHostStackRoute(placeHostId(href) ?? '', session)
    } else {
      router.push(href)
    }
  })

  useEffect(() => {
    const rootState = (): PlaceNavigationState | undefined =>
      container.isReady() ? container.getRootState() : undefined
    trackLaunchPlaceState(rootState)

    async function restore(): Promise<void> {
      // A secondary window opens the route it was created with and never owns the saved place.
      if (currentWindow.secondary) {
        const route = currentWindow.route
        if (route === null || !isAllowedAppWindowRoute(route)) {
          decideLaunchPlace(null)
          return
        }
        const attempt: LaunchPlace = { href: route, tab: 'feed', leftAt: Date.now(), attempts: 0 }
        reopen(attempt)
        decideLaunchPlace(attempt)
        return
      }
      // Read now: the root layout clears the response once it has routed it.
      const byNotification = openedByNotification()
      await whenForeground()
      setTimeout(() => decideLaunchPlace(null), RESTORE_DEADLINE_MS)
      const [raw, url, hosts] = await Promise.all([
        stored,
        Linking.getInitialURL(),
        loadStoredHostProfiles().then((all) => withoutOtherSignIns(all ?? []))
      ])
      const place = launchPlaceToRestore({
        place: readLaunchPlace(raw),
        now: Date.now(),
        explicitLaunch: byNotification || namesScreen(url),
        pairedHostIds: new Set(hosts.map((host) => host.id))
      })
      // Anything opened meanwhile is newer than the stored place.
      const overtaken = (): boolean => launchPlaceDecided() || !isAtHome(rootState())
      if (place === null || overtaken()) {
        return decideLaunchPlace(null)
      }
      const attempt = { ...place, attempts: place.attempts + 1 }
      await AsyncStorage.setItem(LAUNCH_PLACE_KEY, JSON.stringify(attempt))
      if (overtaken()) {
        decideLaunchPlace(null)
        // Nothing was reopened, so replace the attempt just written.
        return saveLaunchPlace()
      }
      reopen(attempt)
      decideLaunchPlace(attempt)
      setTimeout(settleLaunchPlace, SETTLE_MS)
    }

    if (!started) {
      started = true
      void restore().catch(() => decideLaunchPlace(null))
    }
  }, [container, stored])

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- addListener returns its own unsubscribe, which is this effect's cleanup.
  useEffect(() => {
    if (currentWindow.secondary) {
      return
    }
    return container.addListener('state', saveLaunchPlace)
  }, [container])

  useEffect(() => {
    if (currentWindow.secondary) {
      return
    }
    const appState = AppState.addEventListener('change', (next) => {
      if (next !== 'active') {
        settleLaunchPlace()
      }
    })
    return () => appState.remove()
  }, [])

  return null
}
