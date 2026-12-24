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

export const LAUNCH_PLACE_KEY = 'orca:launchPlace:v1'

// The splash waits this long for the last place; past it the launch stays on Feed.
export const RESTORE_DEADLINE_MS = 1000

const pageSessions = new Map<string, string>()
let rootState: () => PlaceNavigationState | undefined = () => undefined
let tab = 'feed'
let attempts = 0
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
  tab = restored?.tab ?? tab
  attempts = restored?.attempts ?? 0
  resolveDecision(restored?.tab ?? null)
}

/** Holds the splash until the last place is open under it, so Feed never flashes first. */
export function launchPlaceReady(): Promise<unknown> {
  const deadline = new Promise<void>((resolve) => setTimeout(resolve, RESTORE_DEADLINE_MS))
  return Promise.race([
    decision,
    deadline.then(() => {
      // Feed is in view now, so a later restore would move the user. iOS can also launch the app
      // in the background for a push, where nobody has seen it yet.
      if (AppState.currentState !== 'background') {
        decideLaunchPlace(null)
      }
    })
  ])
}

/** The Home tab this launch reopens. Taken once, so recovering from a crash still lands on Feed. */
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

export function saveLaunchPlace(): void {
  if (!decided) {
    return
  }
  const place: LaunchPlace = {
    href: placeHrefOf(rootState(), pageSessions),
    tab,
    leftAt: Date.now(),
    attempts
  }
  void AsyncStorage.setItem(LAUNCH_PLACE_KEY, JSON.stringify(place)).catch(() => {})
}

/** The restored screen did not close the app. */
export function settleLaunchPlace(): void {
  attempts = 0
  saveLaunchPlace()
}

// A ?tab= link picks its tab before the decision; saveLaunchPlace itself waits for that.
export function recordHomeTab(next: string): void {
  if (next !== tab) {
    tab = next
    saveLaunchPlace()
  }
}

/** Records the session this screen's page shows; the native route doesn't follow the page's own hops. */
export function useRecordedPageSession(): (href: string) => void {
  const { key } = useRoute()
  useEffect(
    () => () => {
      pageSessions.delete(key)
    },
    [key]
  )
  return (href) => {
    const session = pageSessionAfter(pageSessions.get(key) ?? null, href)
    if (session === null) {
      pageSessions.delete(key)
    } else {
      pageSessions.set(key, session)
    }
    saveLaunchPlace()
  }
}
