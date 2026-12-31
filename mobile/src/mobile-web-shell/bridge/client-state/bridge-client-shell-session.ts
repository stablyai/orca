import { TERMINAL_SETTINGS_STORAGE_KEYS } from '../../page-storage/page-storage-keys'
import type { BridgeClientNotifications } from './bridge-client-notifications'
import {
  readShellSession,
  refreshShellSettings,
  type PendingSetting,
  type BridgeShellSession
} from './bridge-client-session'
import { bridgeRouteMoved } from '../page-lifecycle/bridge-route-update'
import {
  sameSafeAreaInsets,
  ZERO_SAFE_AREA_INSETS,
  type BridgeSafeAreaInsets
} from '../page-geometry/bridge-safe-area-insets'
import {
  EMPTY_PAGE_GEOMETRY,
  samePageGeometry,
  type BridgePageGeometry
} from '../page-geometry/bridge-page-geometry'
import { sameFoldDivision, type BridgeFoldDivision } from '../page-geometry/bridge-fold-division'
import {
  sameTerminalKeyRail,
  type BridgeTerminalKeyRail
} from '../native-capabilities/bridge-terminal-key'
import type {
  BridgeColorScheme,
  BridgeHostMessage,
  BridgeUiLocale
} from '../protocol/bridge-envelope'
import type { BridgeConnectionSnapshot } from '../protocol/bridge-connection-snapshot'
import type { BridgeAppFacts } from '../app-page/bridge-app-page'
import type { BridgeInitRoute } from '../protocol/bridge-init-route'
import { createListenerSet } from '#shared/collections/listener-set'

type InitMessage = Extract<BridgeHostMessage, { type: 'init' }>

// Same-session init preserves exchanges; replacement drops prior work before publishing the new session to listeners.
export type BridgeClientShellSession = {
  current: () => BridgeShellSession | null
  writeStorage: (
    key: string,
    value: string | null,
    post: BridgeClientNotifications['notifyStorageWrite']
  ) => boolean
  accept: (message: InitMessage) => void
  onReady: (listener: () => void) => () => void
  /**
   * Fires each time the shell rewrites a param of the screen this page is already on, which is a
   * second `init` for the session it already holds. Never for the first one, and never for a
   * re-sent `init` whose route is the one the page already holds — a re-asked `ready` is answered
   * with that route and is not a request.
   *
   * One delivery per tap rather than one per distinct value: the shell clears the param after each
   * delivery, so a notification tap for the pane already showing arrives as a real move and a
   * listener that deduplicated by value would lose exactly that one.
   */
  onStorageUpdate: (listener: () => void) => () => void
  onRouteUpdate: (listener: (route: BridgeInitRoute | null) => void) => () => void
  onSafeAreaInsetsUpdate: (listener: (insets: BridgeSafeAreaInsets) => void) => () => void
  onKeyboardInsetUpdate: (listener: (height: number) => void) => () => void
  /** Fires when an `init` moved the fold the page holds, including a replacement's. */
  onPageGeometryUpdate: (listener: (geometry: BridgePageGeometry) => void) => () => void
  onFoldDivisionUpdate: (listener: (division: BridgeFoldDivision | null) => void) => () => void
  /** Fires when an `init` moved the keys the shell's rail shows, including a replacement's. */
  onTerminalKeyRailUpdate: (listener: (keys: BridgeTerminalKeyRail) => void) => () => void
  onColorSchemeUpdate: (listener: (scheme: BridgeColorScheme) => void) => () => void
  onFontScaleUpdate: (listener: (scale: number) => void) => () => void
  onUiLocaleUpdate: (listener: (locale: BridgeUiLocale | null) => void) => () => void
  onAppFactsUpdate: (listener: (facts: BridgeAppFacts) => void) => () => void
  /** Drops the session and every listener waiting on one, which `close` is the only caller of. */
  close: () => void
}

/** The session's listeners, which the page client hands on as its own members. */
export type BridgeShellSessionListeners = Pick<
  BridgeClientShellSession,
  | 'onReady'
  | 'onRouteUpdate'
  | 'onStorageUpdate'
  | 'onSafeAreaInsetsUpdate'
  | 'onKeyboardInsetUpdate'
  | 'onColorSchemeUpdate'
  | 'onFontScaleUpdate'
  | 'onUiLocaleUpdate'
  | 'onPageGeometryUpdate'
  | 'onFoldDivisionUpdate'
  | 'onTerminalKeyRailUpdate'
  | 'onAppFactsUpdate'
>

/** Picked rather than spread: the session's `accept` and `close` are the client's alone. */
export function shellSessionListeners(
  session: BridgeClientShellSession
): BridgeShellSessionListeners {
  return {
    onReady: session.onReady,
    onRouteUpdate: session.onRouteUpdate,
    onStorageUpdate: session.onStorageUpdate,
    onSafeAreaInsetsUpdate: session.onSafeAreaInsetsUpdate,
    onKeyboardInsetUpdate: session.onKeyboardInsetUpdate,
    onColorSchemeUpdate: session.onColorSchemeUpdate,
    onFontScaleUpdate: session.onFontScaleUpdate,
    onUiLocaleUpdate: session.onUiLocaleUpdate,
    onPageGeometryUpdate: session.onPageGeometryUpdate,
    onFoldDivisionUpdate: session.onFoldDivisionUpdate,
    onTerminalKeyRailUpdate: session.onTerminalKeyRailUpdate,
    onAppFactsUpdate: session.onAppFactsUpdate
  }
}

const listenTo =
  <Listener>(listeners: Set<Listener>) =>
  (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

function announce<Value>(
  moved: boolean,
  listeners: ReadonlySet<(value: Value) => void>,
  value: Value
): void {
  if (moved) {
    for (const listener of listeners) {
      listener(value)
    }
  }
}

export function createBridgeClientShellSession(args: {
  onReplaced: () => void
  prime: (connection: BridgeConnectionSnapshot) => void
}): BridgeClientShellSession {
  let session: BridgeShellSession | null = null
  const storageListeners = createListenerSet()
  let writeId = 0
  const pending = new Map<string, PendingSetting>()
  const readyListeners = new Set<() => void>()
  const routeUpdateListeners = new Set<(route: BridgeInitRoute | null) => void>()
  const insetsListeners = new Set<(insets: BridgeSafeAreaInsets) => void>()
  const keyboardListeners = new Set<(height: number) => void>()
  const geometryListeners = new Set<(geometry: BridgePageGeometry) => void>()
  const foldListeners = new Set<(division: BridgeFoldDivision | null) => void>()
  const railListeners = new Set<(keys: BridgeTerminalKeyRail) => void>()
  const schemeListeners = new Set<(scheme: BridgeColorScheme) => void>()
  const fontScaleListeners = new Set<(scale: number) => void>()
  const uiLocaleListeners = new Set<(locale: BridgeUiLocale | null) => void>()
  const appFactsListeners = new Set<(facts: BridgeAppFacts) => void>()

  return {
    current: () => session,
    writeStorage: (key, value, post) => {
      if (!TERMINAL_SETTINGS_STORAGE_KEYS.some((setting) => setting === key)) {
        return post(key, value)
      }
      const id = ++writeId
      if (!post(key, value, id)) {
        return false
      }
      pending.set(key, { id, value })
      return true
    },
    accept: (message) => {
      const held = session
      const update = held !== null && held.sessionId === message.sessionId ? held : null
      if (held !== null && update === null) {
        args.onReplaced()
      }
      if (!update) {
        writeId = message.storageWriteId ?? 0
        pending.clear()
      }
      const settings =
        update && message.refreshTerminalShortcuts
          ? refreshShellSettings(update, message, pending)
          : undefined
      const sent = message.safeAreaInsets ?? ZERO_SAFE_AREA_INSETS
      const movedInsets = held !== null && !sameSafeAreaInsets(held.safeAreaInsets, sent)
      // Reuse equal values’ identity so repeated ready cannot rerender keyed readers.
      const safeAreaInsets = held === null || movedInsets ? sent : held.safeAreaInsets
      const keyboardInset = message.keyboardInset ?? 0
      const movedKeyboard = held !== null && held.keyboardInset !== keyboardInset
      const sentGeometry = message.pageGeometry ?? EMPTY_PAGE_GEOMETRY
      const movedGeometry = held !== null && !samePageGeometry(held.pageGeometry, sentGeometry)
      const pageGeometry = held === null || movedGeometry ? sentGeometry : held.pageGeometry
      const sentFold = message.foldDivision ?? null
      const movedFold = held !== null && !sameFoldDivision(held.foldDivision, sentFold)
      const foldDivision = held === null || movedFold ? sentFold : held.foldDivision
      const sentRail = message.terminalKeyRail ?? []
      const movedRail = held !== null && !sameTerminalKeyRail(held.terminalKeyRail, sentRail)
      const terminalKeyRail = held === null || movedRail ? sentRail : held.terminalKeyRail
      const colorScheme = message.colorScheme ?? 'dark'
      const movedScheme = held !== null && held.colorScheme !== colorScheme
      const fontScale = message.fontScale ?? 1
      const movedFontScale = held !== null && held.fontScale !== fontScale
      const uiLocale = message.uiLocale ?? null
      const movedUiLocale = held !== null && held.uiLocale !== uiLocale
      // Compared by value: every other repeated `init` carries the same facts.
      // Computers not read yet are not none: a page drawn from the last launch keeps the ones it has.
      const sentApp = message.app
        ? { ...message.app, computers: message.app.computers ?? held?.app?.computers ?? null }
        : null
      const movedApp = held !== null && JSON.stringify(held.app) !== JSON.stringify(sentApp)
      const app = held === null || movedApp ? sentApp : held.app
      session =
        update === null
          ? {
              ...readShellSession(message),
              app,
              safeAreaInsets,
              pageGeometry,
              foldDivision,
              terminalKeyRail
            }
          : {
              ...update,
              ...settings,
              route: message.route ?? null,
              safeAreaInsets,
              keyboardInset,
              keyboardMotionMs: message.keyboardMotionMs,
              keyboardMove: message.keyboardMove,
              pageGeometry,
              foldDivision,
              terminalKeyRail,
              colorScheme,
              fontScale,
              uiLocale,
              app,
              hostStatus: message.hostStatus ?? null,
              hostStatusComplete: message.hostStatusComplete === true
            }
      // Re-primed either way, because a second `init` is also how the page recovers a cache it has
      // refused a `state` frame into: the shell rebuilt under it publishes a generation the page's
      // own is newer than, and this frame is what puts the two back in step. A pane update carries
      // the same snapshot it already holds, which `prime` answers with no transition.
      args.prime(message.connection)
      for (const listener of readyListeners) {
        listener()
      }
      readyListeners.clear()
      if (settings) {
        storageListeners.notify()
      }
      announce(movedInsets, insetsListeners, safeAreaInsets)
      announce(movedKeyboard, keyboardListeners, keyboardInset)
      announce(movedGeometry, geometryListeners, pageGeometry)
      announce(movedFold, foldListeners, foldDivision)
      announce(movedRail, railListeners, terminalKeyRail)
      announce(movedScheme, schemeListeners, colorScheme)
      announce(movedFontScale, fontScaleListeners, fontScale)
      announce(movedUiLocale, uiLocaleListeners, uiLocale)
      if (app !== null) {
        announce(movedApp, appFactsListeners, app)
      }
      // Only a route that moved is an update. The shell answers every `ready` with the route it
      // holds, and the page re-asks after a refused `state` frame, so publishing each of those
      // would hand the pane hook the route it is already on.
      if (update === null || !bridgeRouteMoved(update.route, session.route)) {
        return
      }
      for (const listener of routeUpdateListeners) {
        listener(session.route)
      }
    },
    onReady: (listener) => {
      if (session !== null) {
        listener()
        return () => undefined
      }
      readyListeners.add(listener)
      return () => {
        readyListeners.delete(listener)
      }
    },
    // Not fired on subscribe, and no replay: a listener that arrives late reads the route it wants
    // off `current`, and what this publishes is the fact that one moved.
    onStorageUpdate: storageListeners.subscribe,
    onRouteUpdate: listenTo(routeUpdateListeners),
    onSafeAreaInsetsUpdate: listenTo(insetsListeners),
    onKeyboardInsetUpdate: listenTo(keyboardListeners),
    onPageGeometryUpdate: listenTo(geometryListeners),
    onFoldDivisionUpdate: listenTo(foldListeners),
    onTerminalKeyRailUpdate: listenTo(railListeners),
    onColorSchemeUpdate: listenTo(schemeListeners),
    onAppFactsUpdate: listenTo(appFactsListeners),
    onFontScaleUpdate: listenTo(fontScaleListeners),
    onUiLocaleUpdate: listenTo(uiLocaleListeners),
    close: () => {
      session = null
      pending.clear()
      readyListeners.clear()
    }
  }
}
