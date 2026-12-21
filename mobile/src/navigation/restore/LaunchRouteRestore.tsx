import { useEffect, useState } from 'react'
import { AppState, Linking } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { useNavigationContainerRef, useRootNavigationState, useRouter } from 'expo-router'
import { loadHostCatalog } from '../../host-catalog/host-store'
import {
  LAUNCH_ROUTE_SNAPSHOT_KEY,
  launchRestoreOf,
  launchStackOf,
  readLaunchRouteSnapshot,
  type RootNavigationState
} from './launch-route-snapshot'
import {
  clearLaunchPageTrails,
  livePageTrails,
  onPageTrailsChange,
  seedLaunchPageTrails
} from './page-trail-store'

// A restored screen that stays up this long did not close the app.
const SETTLE_MS = 5000
const SAVE_DEBOUNCE_MS = 400
// The splash waits for the restore this long, so a slow store cannot hold the app on its logo.
const SPLASH_WAIT_MS = 1500

let stored: Promise<string | null> = Promise.resolve(null)
let settle: () => void = () => {}
const settled = new Promise<void>((resolve) => {
  settle = resolve
})
let started = false
let recording = false
let attempts = 0
let written: string | null | undefined

/** Hand over the stored snapshot, read with the other boot preferences. */
export function startLaunchRouteRestore(raw: Promise<string | null>): void {
  stored = raw.catch(() => null)
}

/** Resolves once the launch has reopened its screens or decided not to. */
export function launchRouteRestoreSettled(): Promise<void> {
  return Promise.race([
    settled,
    new Promise<void>((resolve) => setTimeout(resolve, SPLASH_WAIT_MS))
  ])
}

// A link that names a screen or an action of its own; the dev client's launcher link does not.
function isExplicitLaunchUrl(url: string | null | undefined): boolean {
  if (!url || url.includes('expo-development-client')) {
    return false
  }
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[?#]/, 1)[0] ?? ''
  return rest.replace(/^\/+/, '') !== ''
}

function openedByNotification(): boolean {
  try {
    return Notifications.getLastNotificationResponse() !== null
  } catch {
    return false
  }
}

// Process-lifetime on purpose: the restored screen staying up must clear the attempt count even after a re-render.
function settleLater(rootState: () => RootNavigationState | undefined): void {
  setTimeout(() => {
    attempts = 0
    clearLaunchPageTrails()
    save(rootState())
  }, SETTLE_MS)
}

/** Saves shortly after the stack or a page trail changes; the returned function stops and saves once more. */
function recordNavigation(container: ReturnType<typeof useNavigationContainerRef>): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    save(container.isReady() ? container.getRootState() : undefined)
  }
  const schedule = (): void => {
    if (timer === null) {
      timer = setTimeout(flush, SAVE_DEBOUNCE_MS)
    }
  }
  const offState = container.addListener('state', schedule)
  const offTrails = onPageTrailsChange(schedule)
  // iOS may not run a pending timer before it suspends the app.
  const appState = AppState.addEventListener('change', (next) => {
    if (next !== 'active') {
      flush()
    }
  })
  return () => {
    offState()
    offTrails()
    appState.remove()
    flush()
  }
}

function save(state: RootNavigationState | undefined): void {
  if (!recording) {
    return
  }
  const stack = launchStackOf(state)
  // A stack that cannot be reopened keeps the last one that could.
  if (stack === null) {
    return
  }
  const next =
    stack.length === 0 ? null : JSON.stringify({ stack, trails: livePageTrails(), attempts })
  if (next === written) {
    return
  }
  written = next
  void (
    next === null
      ? AsyncStorage.removeItem(LAUNCH_ROUTE_SNAPSHOT_KEY)
      : AsyncStorage.setItem(LAUNCH_ROUTE_SNAPSHOT_KEY, next)
  ).catch(() => {})
}

/**
 * Reopens the screens the app was closed on (iOS evicts it in the background), with the stack inside
 * each page, so Back returns the way the user came. Then keeps the stored copy current.
 */
export function LaunchRouteRestore(): null {
  const container = useNavigationContainerRef()
  const router = useRouter()
  const ready = useRootNavigationState()?.key !== undefined
  // Read during render: the root layout's notification effect clears the response.
  const [byNotification] = useState(openedByNotification)

  useEffect(() => {
    if (!ready || started) {
      return
    }
    started = true
    const rootState = (): RootNavigationState | undefined =>
      container.isReady() ? container.getRootState() : undefined
    void (async () => {
      const [raw, url] = await Promise.all([stored, Linking.getInitialURL().catch(() => null)])
      const snapshot = readLaunchRouteSnapshot(raw)
      const explicitLaunch = byNotification || isExplicitLaunchUrl(url)
      const hosts = snapshot && !explicitLaunch ? await loadHostCatalog().catch(() => []) : []
      const restore = launchRestoreOf({
        snapshot,
        explicitLaunch,
        knownHostIds: new Set(hosts.map((host) => host.id))
      })
      // Anything already opened over Home is newer than the stored stack.
      if (restore === null || launchStackOf(rootState())?.length !== 0) {
        return
      }
      attempts = restore.attempts + 1
      const attempted = JSON.stringify({ ...restore, attempts })
      written = attempted
      await AsyncStorage.setItem(LAUNCH_ROUTE_SNAPSHOT_KEY, attempted).catch(() => {})
      seedLaunchPageTrails(restore.trails)
      for (const href of restore.stack) {
        router.push(href)
      }
      settleLater(rootState)
    })()
      .catch(() => {})
      .finally(() => {
        recording = true
        settle()
      })
  }, [byNotification, container, ready, router])

  useEffect(() => {
    if (!ready) {
      return
    }
    return recordNavigation(container)
  }, [container, ready])

  return null
}
