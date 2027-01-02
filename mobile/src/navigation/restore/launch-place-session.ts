import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useRoute } from 'expo-router'
import {
  pageSessionAfter,
  placeOf,
  placeSessionTarget,
  screenHref,
  type LaunchPlace,
  type PagePlace,
  type PlaceNavigationState,
  type PlaceRoute,
  type PlaceStack
} from './launch-place'
import { markLaunchReopened } from './launch-reopened'

export const LAUNCH_PLACE_KEY = 'orca:launchPlace:v1'

// The splash waits this long for the last place; past it the launch stays on Feed.
export const RESTORE_DEADLINE_MS = 1000

// Leaving the app stamps leftAt. This bounds how old it gets if the app dies on screen instead.
const LEFT_AT_REFRESH_MS = 5 * 60 * 1000

const pages = new Map<string, PagePlace>()
let rootState: () => PlaceNavigationState | undefined = () => undefined
let tab = 'feed'
let attempts = 0
let saved: LaunchPlace | null = null
let decided = false
let resolveDecision: (restoredTab: string | null) => void = () => {}
const decision = new Promise<string | null>((resolve) => {
  resolveDecision = resolve
})
let launchTabTaken = false
// What a launch reopens, until its page says where it is.
let reopening: { stack: PlaceStack; page: PagePlace; onScreen: boolean } | null = null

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

// The same workspace id can be on two servers.
function screenIdentity(href: string): string {
  const [path, query] = href.split('?')
  const params = new URLSearchParams(query)
  return JSON.stringify([path, params.get('executionHost'), params.get('expectedPeerFingerprint')])
}

function reopenedPage(screen: PlaceRoute): PagePlace | undefined {
  return reopening && screenIdentity(screenHref(screen)) === screenIdentity(reopening.stack.screen)
    ? reopening.page
    : undefined
}

function pageOf(screen: PlaceRoute): PagePlace | undefined {
  return (screen.key === undefined ? undefined : pages.get(screen.key)) ?? reopenedPage(screen)
}

function currentPlace(): LaunchPlace {
  const place = placeOf(rootState(), pageOf)
  if (reopening && place.href !== null) {
    reopening.onScreen = true
  } else if (reopening?.onScreen) {
    // Left before its page opened, so opening that computer again is a fresh visit.
    reopening = null
  }
  return { ...place, tab, leftAt: Date.now(), attempts }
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

function samePlace(a: LaunchPlace, b: LaunchPlace): boolean {
  return JSON.stringify({ ...a, leftAt: 0 }) === JSON.stringify({ ...b, leftAt: 0 })
}

function savePageReport(): void {
  if (!decided) {
    return
  }
  const place = currentPlace()
  const unchanged =
    saved !== null &&
    samePlace(place, saved) &&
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

// A ?tab= link picks its tab before the decision; saveLaunchPlace itself waits for that.
export function recordHomeTab(next: string): void {
  if (next !== tab) {
    tab = next
    saveLaunchPlace()
  }
}

/** The screen about to open hands its page this stack to rebuild. */
export function reopenPlaceStack(stack: PlaceStack, href: string): void {
  const session = placeSessionTarget(href) === null ? null : href
  reopening = { stack, page: { session, trail: stack.trail }, onScreen: false }
}

/** The stack this screen's page starts with, when it is the one a launch reopens. */
export function useReopenedTrail(): string[] | undefined {
  const route = useRoute()
  const [trail] = useState(() => reopenedPage(route)?.trail)
  return trail
}

/** Records what this screen's page shows; the native route doesn't follow the page's own hops. */
export function useRecordedPageSession(): (href: string, trail?: string[]) => void {
  const route = useRoute()
  const { key } = route
  useEffect(
    () => () => {
      pages.delete(key)
    },
    [key]
  )
  return (href, trail) => {
    pages.set(key, {
      session: pageSessionAfter(pageOf(route)?.session ?? null, href, trail),
      trail
    })
    reopening = null
    savePageReport()
  }
}

export const isHomeInView = (_tab: string): Promise<boolean> => Promise.resolve(true)
