import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import { onPageAppInactive } from '../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { LAUNCH_PICTURE_TARGETS_KEY } from '../mobile-web-shell/bridge/app-page/launch-picture-targets-key'
import { HOME_SKELETON_TEST_ID, LAUNCH_TARGET_PREFIX } from './tabs/home-skeleton-test-id'

const PRESSABLE = '[role="button"],[role="tab"],[role="link"],button,a[href],[tabindex="0"]'
const MAX_TARGETS = 80
// The app stops waiting by itself; this only ends the checks.
const FILL_IN_MS = 6_000
// A slow computer's rows can follow the picture; another touch means the user has moved on.
const PRESS_WITHIN_MS = 4_000

const targetsSchema = z.array(
  z.tuple([z.number(), z.number(), z.number(), z.number(), z.string().min(1), z.string()])
)
type Target = z.infer<typeof targetsSchema>[number]

/**
 * What a press on `element` opens: the first part of its label or the first words in it, and the part after.
 * That second part names its computer or workspace where two share a name, else its state, which changes
 * while the app is closed.
 */
function nameOf(element: Element): [name: string, rest: string] {
  const id = element.getAttribute('data-testid')
  if (id?.startsWith(LAUNCH_TARGET_PREFIX)) {
    return [id, '']
  }
  const parts: string[] = element.getAttribute('aria-label')?.split(/[,،、，]/) ?? []
  if (parts.length === 0) {
    const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (parts.length < 2 && words.nextNode()) {
      parts.push(...(words.currentNode.textContent?.trim() ? [words.currentNode.textContent] : []))
    }
  }
  const [name = '', rest = ''] = parts.map((part) => part.trim().slice(0, 80))
  return [name, rest]
}

function targetsInView(): Target[] {
  return [...document.querySelectorAll(PRESSABLE)]
    .flatMap((element): Target[] => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const inView = width > 0 && height > 0 && y + height > 0 && y < window.innerHeight
      const [name, rest] = inView ? nameOf(element) : ['', '']
      return name === ''
        ? []
        : [[Math.round(x), Math.round(y), Math.round(width), Math.round(height), name, rest]]
    })
    .slice(0, MAX_TARGETS)
}

const filledIn = (): boolean =>
  document.querySelector(`[data-testid="${HOME_SKELETON_TEST_ID}"]`) === null

/** A launch opens Home at its top with nothing over it; a picture of anything else would jump. */
function looksLikeALaunch(): boolean {
  if (
    !filledIn() ||
    // On an opened iPhone Duo a computer's screen stands beside Home, and a launch opens without it.
    window.location.pathname.startsWith('/h/') ||
    document.querySelector('[aria-modal="true"]') ||
    document.activeElement?.matches('input,textarea')
  ) {
    return false
  }
  return document
    .elementsFromPoint(window.innerWidth / 2, window.innerHeight / 2)
    .every((element) => element.scrollTop < 8)
}

/**
 * Presses what the user tapped in the picture, wherever it is now: rows move while the app is closed, and
 * opening what slid under the finger would be worse than nothing. False when it is not here, or not yet.
 */
function pressSameTarget(tap: { x: number; y: number }, targets: readonly Target[]): boolean {
  const seen = targets
    .filter(([x, y, w, h]) => tap.x >= x && tap.x < x + w && tap.y >= y && tap.y < y + h)
    .sort((a, b) => a[2] * a[3] - b[2] * b[3])[0]
  if (!seen) {
    return true
  }
  const sameNow = [...document.querySelectorAll<HTMLElement>(PRESSABLE)].filter(
    (element) => nameOf(element)[0] === seen[4]
  )
  const under = document.elementFromPoint(tap.x, tap.y)
  const only =
    sameNow.length === 1 && targets.filter((target) => target[4] === seen[4]).length === 1
  const target =
    sameNow.find(
      (element) => element.contains(under) && (only || nameOf(element)[1] === seen[5])
    ) ??
    // Elsewhere it may be another computer's of the same name, so all of it must match.
    (sameNow.length === 1 && nameOf(sameNow[0])[1] === seen[5] ? sameNow[0] : undefined)
  target?.click()
  return target !== undefined
}

let started = false

/** Lets the app show the last picture of Home while this page starts, and answers a tap made on it. */
export function startLaunchPicture(): void {
  const computers = readPageComputers()
  if (started || computers === null) {
    return
  }
  started = true
  const { facts, onFacts, act } = computers
  const tell = (action: 'keep-launch-picture' | 'home-filled'): void =>
    void act({ action }).catch(() => undefined)

  const targets = AsyncStorage.getItem(LAUNCH_PICTURE_TARGETS_KEY)
    .then((raw) => targetsSchema.safeParse(JSON.parse(raw ?? '[]')).data ?? [])
    .catch((): Target[] => [])
  let pressed = false
  const press = (): void => {
    const tap = facts().launchTap
    if (tap && !pressed) {
      pressed = true
      const giveUpAt = performance.now() + PRESS_WITHIN_MS
      let movedOn = false
      window.addEventListener('pointerdown', () => (movedOn = true), { once: true, capture: true })
      let { focused } = facts()
      // Another screen can cover Home without a touch here, as when a notification opens.
      onFacts((next) => {
        movedOn ||= focused && !next.focused
        focused = next.focused
      })
      const attempt = (held: readonly Target[]): void => {
        if (movedOn || performance.now() >= giveUpAt) {
          return
        }
        if (!(focused && pressSameTarget(tap, held))) {
          setTimeout(() => attempt(held), 60)
        }
      }
      void targets.then(attempt)
    }
  }
  onFacts(press)

  const until = performance.now() + FILL_IN_MS
  const check = (): void => {
    if (!filledIn() && performance.now() < until) {
      setTimeout(check, 30)
      return
    }
    // Two frames, so the rows that replaced the stand-ins are on the screen.
    requestAnimationFrame(() => requestAnimationFrame(() => tell('home-filled')))
  }
  check()

  onPageAppInactive(() => {
    // A card about a workspace being made is gone by the next launch.
    if (facts().focused && !facts().sentWorkspaces?.length && looksLikeALaunch()) {
      void AsyncStorage.setItem(LAUNCH_PICTURE_TARGETS_KEY, JSON.stringify(targetsInView()))
      tell('keep-launch-picture')
    }
  })
}
