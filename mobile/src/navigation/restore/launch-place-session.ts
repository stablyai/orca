import { useEffect } from 'react'
import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useRoute } from 'expo-router'
import {
  pageSessionAfter,
  placeHrefOf,
  type LaunchPlace,
  type PlaceNavigationState
} from './launch-place'
import { markLaunchReopened } from './launch-reopened'

export const LAUNCH_PLACE_KEY = 'orca:launchPlace:v1'

// The splash waits this long for the last place; past it the launch stays on Home's first tab.
export const RESTORE_DEADLINE_MS = 1000

// Leaving the app stamps leftAt. This bounds how old it gets if the app dies on screen instead.
const LEFT_AT_REFRESH_MS = 5 * 60 * 1000

const pageSessions = new Map<string, string>()
let rootState: () => PlaceNavigationState | undefined = () => undefined
// Empty until Home says which it shows: an unknown tab opens the first.
let tab = ''
let attempts = 0
let saved: LaunchPlace | null = null
let decided = false
let resolveDecision: (restoredTab: string | null) => void = () => {}
const decision = new Promise<string | null>((resolve) => {
  resolveDecision = resolve
})
let launchTabTaken = false

/** Whether this launch has reopened its last place or given up on it; places are saved only from then on. */
export function launchPlaceDecided(): boolean {
  return decided
}

export function decideLaunchPlace(restored: LaunchPlace | null): void {
  if (decided) {
    return
  }
  decided = true
  markLaunchReopened(restored?.href != null)
  tab = restored?.tab ?? tab
  attempts = restored?.attempts ?? 0
  resolveDecision(restored?.tab ?? null)
}

/** Holds the splash until the last place is open under it, so Home never flashes first. */
export function launchPlaceReady(): Promise<unknown> {
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, RESTORE_DEADLINE_MS))
  return Promise.race([
    decision,
    deadline.then(() => {
      // Home is in view now, so a later restore would move the user. iOS can also launch the app
      // in the background for a push, where nobody has seen it yet.
      if (AppState.currentState !== 'background') {
        decideLaunchPlace(null)
      }
    })
  ])
}

/** The Home tab this launch reopens. Taken once, so recovering from a crash still lands on the first tab. */
export function takeLaunchHomeTab(): Promise<string | null> {
  if (launchTabTaken) {
    return Promise.resolve(null)
  }
  launchTabTaken = true
  return decision
}

export function trackLaunchPlaceState(read: () => PlaceNavigationState | undefined): void {
  rootState = read
}

function currentPlace(): LaunchPlace {
  return { href: placeHrefOf(rootState(), pageSessions), tab, leftAt: Date.now(), attempts }
}

function writeLaunchPlace(place: LaunchPlace): void {
  saved = place
  void AsyncStorage.setItem(LAUNCH_PLACE_KEY, JSON.stringify(place)).catch(() => {
    saved = null
  })
}

export function saveLaunchPlace(): void {
  if (decided) {
    writeLaunchPlace(currentPlace())
  }
}

// A page also reports hops that only change its Back stack, which is never stored.
function savePageReport(): void {
  if (!decided) {
    return
  }
  const place = currentPlace()
  const unchanged =
    saved !== null &&
    place.href === saved.href &&
    place.tab === saved.tab &&
    place.attempts === saved.attempts &&
    place.leftAt >= saved.leftAt &&
    place.leftAt - saved.leftAt < LEFT_AT_REFRESH_MS
  if (!unchanged) {
    writeLaunchPlace(place)
  }
}

/** The restored screen did not close the app. */
export function settleLaunchPlace(): void {
  attempts = 0
  saveLaunchPlace()
}

/** The Home tab in view, for a page that takes Home over from another. */
export function currentHomeTab(): string {
  return tab
}

export function recordHomeTab(next: string): void {
  if (decided && next !== tab) {
    tab = next
    saveLaunchPlace()
  }
}

/** Records the session this screen's page shows; the native route doesn't follow the page's own hops. */
export function useRecordedPageSession(): (href: string, trail?: readonly string[]) => void {
  const { key } = useRoute()
  useEffect(
    () => () => {
      pageSessions.delete(key)
    },
    [key]
  )
  return (href, trail) => {
    const session = pageSessionAfter(pageSessions.get(key) ?? null, href, trail)
    if (session === null) {
      pageSessions.delete(key)
    } else {
      pageSessions.set(key, session)
    }
    savePageReport()
  }
}
