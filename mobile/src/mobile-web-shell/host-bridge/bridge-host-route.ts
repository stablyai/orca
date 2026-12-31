import {
  EMPTY_PAGE_GEOMETRY,
  samePageGeometry,
  type BridgePageGeometry
} from '../bridge/page-geometry/bridge-page-geometry'
import { BridgeInitRouteSchema, type BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import type { BridgeColorScheme, BridgeUiLocale } from '../bridge/protocol/bridge-envelope'
import { readBridgeRouteUpdate } from '../bridge/page-lifecycle/bridge-route-update'
import {
  sameSafeAreaInsets,
  ZERO_SAFE_AREA_INSETS,
  type BridgeSafeAreaInsets
} from '../bridge/page-geometry/bridge-safe-area-insets'
import type { BridgeKeyboardMove } from '../bridge/page-geometry/bridge-keyboard-inset'
import {
  sameFoldDivision,
  type BridgeFoldDivision
} from '../bridge/page-geometry/bridge-fold-division'
import {
  sameTerminalKeyRail,
  type BridgeTerminalKeyRail
} from '../bridge/native-capabilities/bridge-terminal-key'

export type BridgeHostRoute = {
  readonly current: () => BridgeInitRoute | null
  readonly openIssue: () => string
  // Hold the newest same-screen route even if posting fails; the next document’s ready repairs delivery. Track no receipt; the page consumes/clears its own one-shot params.
  readonly publish: (next: BridgeInitRoute, deliverable: boolean) => void
  readonly safeAreaInsets: () => BridgeSafeAreaInsets
  // Hold changed insets even when posting fails so the next ready carries them.
  readonly publishSafeAreaInsets: (next: BridgeSafeAreaInsets, deliverable: boolean) => void
  readonly keyboardInset: () => number
  readonly publishKeyboardInset: (
    next: number,
    motion: { motionMs?: number; move?: BridgeKeyboardMove },
    deliverable: boolean
  ) => void
  /** The fold the next `init` carries; null when none splits the page. */
  readonly pageGeometry: () => BridgePageGeometry
  readonly publishPageGeometry: (next: BridgePageGeometry, deliverable: boolean) => void
  readonly foldDivision: () => BridgeFoldDivision | null
  /** Moves the held fold on the same lane as the insets. */
  readonly publishFoldDivision: (next: BridgeFoldDivision | null, deliverable: boolean) => void
  /** The keys the next `init` tells the page the shell's rail shows beside it. */
  readonly terminalKeyRail: () => BridgeTerminalKeyRail
  /** Moves the rail's keys on the same lane as the insets. */
  readonly publishTerminalKeyRail: (next: BridgeTerminalKeyRail, deliverable: boolean) => void
  readonly colorScheme: () => BridgeColorScheme
  readonly publishColorScheme: (next: BridgeColorScheme, deliverable: boolean) => void
  readonly publishFontScale: (next: number, deliverable: boolean) => void
  readonly uiLocale: () => BridgeUiLocale | undefined
  readonly publishUiLocale: (next: BridgeUiLocale, deliverable: boolean) => void
  /** What `init` says of the view the page is shown in. */
  readonly shown: () => {
    safeAreaInsets: BridgeSafeAreaInsets
    keyboardInset: number
    keyboardMotionMs: number | undefined
    keyboardMove: BridgeKeyboardMove | undefined
    pageGeometry: BridgePageGeometry
    foldDivision: BridgeFoldDivision | null
    terminalKeyRail: BridgeTerminalKeyRail
    colorScheme: BridgeColorScheme
    fontScale: number
    uiLocale: BridgeUiLocale | undefined
  }
}

// Parse against the page’s route schema before init; interpolated host ids with query/hash/whitespace/dot segments could otherwise leave a blank page asking forever.
// Only publish changes the held route; delivery is not tracked, and different-screen navigation remounts the shell.
export function createBridgeHostRoute(args: {
  opened: BridgeInitRoute
  refused: boolean
  sendInit: () => void
  onRefused: (issue: string) => void
  safeAreaInsets?: BridgeSafeAreaInsets
  keyboardInset?: number
  pageGeometry?: BridgePageGeometry
  foldDivision?: BridgeFoldDivision | null
  terminalKeyRail?: BridgeTerminalKeyRail
  colorScheme?: BridgeColorScheme
  fontScale?: number
  uiLocale?: BridgeUiLocale
}): BridgeHostRoute {
  const parsed = BridgeInitRouteSchema.safeParse(args.opened)
  let route = parsed.success && !args.refused ? parsed.data : null
  let insets = args.safeAreaInsets ?? ZERO_SAFE_AREA_INSETS
  let keyboard = args.keyboardInset ?? 0
  let keyboardMovesUntil: number | undefined
  let keyboardMove: BridgeKeyboardMove | undefined
  let geometry = args.pageGeometry ?? EMPTY_PAGE_GEOMETRY
  let fold = args.foldDivision ?? null
  let rail = args.terminalKeyRail ?? []
  let scheme = args.colorScheme ?? 'dark'
  let fontScale = args.fontScale ?? 1
  let uiLocale = args.uiLocale
  return {
    current: () => route,
    shown: () => ({
      safeAreaInsets: insets,
      keyboardInset: keyboard,
      // What is left of it, so an init sent after the keyboard has stopped moves nothing.
      keyboardMotionMs:
        keyboardMovesUntil === undefined ? undefined : Math.max(0, keyboardMovesUntil - Date.now()),
      keyboardMove,
      pageGeometry: geometry,
      foldDivision: fold,
      terminalKeyRail: rail,
      colorScheme: scheme,
      fontScale,
      uiLocale
    }),
    openIssue: () => (parsed.success ? 'unknown' : (parsed.error.issues[0]?.message ?? 'unknown')),
    publish: (next, deliverable) => {
      const update = readBridgeRouteUpdate({ held: route, next, deliverable })
      if (update.kind === 'refuse') {
        args.onRefused(update.issue)
        return
      }
      route = update.route
      if (update.kind === 'send') {
        args.sendInit()
      }
    },
    safeAreaInsets: () => insets,
    publishSafeAreaInsets: (next, deliverable) => {
      if (sameSafeAreaInsets(insets, next)) {
        return
      }
      insets = next
      if (deliverable) {
        args.sendInit()
      }
    },
    keyboardInset: () => keyboard,
    publishKeyboardInset: (next, { motionMs, move }, deliverable) => {
      // Kept for a height already known too: a host built with the keyboard up starts from the height alone.
      keyboardMovesUntil = motionMs === undefined ? undefined : Date.now() + motionMs
      keyboardMove = move
      if (keyboard === next) {
        return
      }
      keyboard = next
      if (deliverable) {
        args.sendInit()
      }
    },
    pageGeometry: () => geometry,
    publishPageGeometry: (next, deliverable) => {
      if (samePageGeometry(geometry, next)) {
        return
      }
      geometry = next
      if (deliverable) {
        args.sendInit()
      }
    },
    foldDivision: () => fold,
    publishFoldDivision: (next, deliverable) => {
      if (sameFoldDivision(fold, next)) {
        return
      }
      fold = next
      if (deliverable) {
        args.sendInit()
      }
    },
    terminalKeyRail: () => rail,
    publishTerminalKeyRail: (next, deliverable) => {
      if (sameTerminalKeyRail(rail, next)) {
        return
      }
      rail = next
      if (deliverable) {
        args.sendInit()
      }
    },
    colorScheme: () => scheme,
    publishColorScheme: (next, deliverable) => {
      if (scheme === next) {
        return
      }
      scheme = next
      if (deliverable) {
        args.sendInit()
      }
    },
    publishFontScale: (next, deliverable) => {
      if (fontScale === next) {
        return
      }
      fontScale = next
      if (deliverable) {
        args.sendInit()
      }
    },
    uiLocale: () => uiLocale,
    publishUiLocale: (next, deliverable) => {
      if (uiLocale === next) {
        return
      }
      uiLocale = next
      if (deliverable) {
        args.sendInit()
      }
    }
  }
}
