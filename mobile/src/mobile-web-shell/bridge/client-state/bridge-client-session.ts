import { TERMINAL_SETTINGS_STORAGE_KEYS } from '../../page-storage/page-storage-keys'
import type {
  BridgeColorScheme,
  BridgeGrants,
  BridgeHostMessage,
  BridgeInitHost,
  BridgeUiLocale
} from '../protocol/bridge-envelope'
import type { BridgeAppFacts } from '../app-page/bridge-app-page'
import type { BridgeInitRoute } from '../protocol/bridge-init-route'
import {
  ZERO_SAFE_AREA_INSETS,
  type BridgeSafeAreaInsets
} from '../page-geometry/bridge-safe-area-insets'
import { EMPTY_PAGE_GEOMETRY, type BridgePageGeometry } from '../page-geometry/bridge-page-geometry'
import type { BridgeFoldDivision } from '../page-geometry/bridge-fold-division'
import type { BridgeKeyboardMove } from '../page-geometry/bridge-keyboard-inset'
import type { BridgeTerminalKeyRail } from '../native-capabilities/bridge-terminal-key'

export type BridgeShellSession = {
  sessionId: string
  buildId: string
  grants: BridgeGrants
  route: BridgeInitRoute | null
  pageRoutes: readonly string[]
  // Null means an older shell supplied no grant pairs; distinguish that from a target needing no grants and retain the older handoff rule.
  pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[] | null
  safeAreaInsets: BridgeSafeAreaInsets
  keyboardInset: number
  /** How long the keyboard takes to reach `keyboardInset`; undefined from apps that do not say. */
  keyboardMotionMs: number | undefined
  keyboardMove: BridgeKeyboardMove | undefined
  // Older shells omit this and paint dark native chrome, so absent means dark.
  colorScheme: BridgeColorScheme
  /** 1 for every shell before the field, and on Android, whose WebView zooms text itself. */
  fontScale: number
  /** The fold splitting the page on a partially folded device; null when none does, which is
   *  every device that does not fold and every shell before the field. */
  pageGeometry: BridgePageGeometry
  foldDivision: BridgeFoldDivision | null
  /** The keys the shell's rail shows beside this page; empty for every shell before the field. */
  terminalKeyRail: BridgeTerminalKeyRail
  // Null means an older shell sent no language; the page then follows the WebView's languages.
  uiLocale: BridgeUiLocale | null
  /** Null for a shell too old to name it; the page's own `loadHosts()` then answers with nothing. */
  host: BridgeInitHost | null
  /** Null for a page that belongs to one computer. */
  app: BridgeAppFacts | null
  storage: Readonly<Record<string, string>>
  // Oversize keys are withheld from storage and reject writes locally; older shells omit this additive field.
  storageOversize: readonly string[]
  ownsHostArea: boolean
  scopedAnnotations?: boolean
  chatRecovery?: boolean
  /** The shell's proven host status at this init, unvalidated; null from shells that send none. */
  hostStatus: unknown
  /** True only when hostStatus is a full fresh desktop reply from this host mount. */
  hostStatusComplete: boolean
}

// Normalize the wire’s absent route to one client-side shape; undefined and missing serialize identically.
export function readShellSession(
  message: Extract<BridgeHostMessage, { type: 'init' }>
): BridgeShellSession {
  return {
    sessionId: message.sessionId,
    buildId: message.buildId,
    grants: message.grants,
    route: message.route ?? null,
    pageRoutes: message.pageRoutes ?? [],
    pageRouteGrants: message.pageRouteGrants ?? null,
    safeAreaInsets: message.safeAreaInsets ?? ZERO_SAFE_AREA_INSETS,
    keyboardInset: message.keyboardInset ?? 0,
    keyboardMotionMs: message.keyboardMotionMs,
    keyboardMove: message.keyboardMove,
    pageGeometry: message.pageGeometry ?? EMPTY_PAGE_GEOMETRY,
    foldDivision: message.foldDivision ?? null,
    terminalKeyRail: message.terminalKeyRail ?? [],
    colorScheme: message.colorScheme ?? 'dark',
    fontScale: message.fontScale ?? 1,
    uiLocale: message.uiLocale ?? null,
    host: message.host ?? null,
    app: message.app ?? null,
    storage: message.storage ?? {},
    storageOversize: message.storageOversize ?? [],
    ownsHostArea: message.ownsHostArea === true,
    scopedAnnotations: message.scopedAnnotations === true,
    chatRecovery: message.chatRecovery === true,
    hostStatus: message.hostStatus ?? null,
    hostStatusComplete: message.hostStatusComplete === true
  }
}

export type PendingSetting = { id: number; value: string | null }

export function refreshShellSettings(
  held: BridgeShellSession,
  message: Extract<BridgeHostMessage, { type: 'init' }>,
  pending: Map<string, PendingSetting>
): Pick<BridgeShellSession, 'storage' | 'storageOversize'> {
  const storage = { ...held.storage }
  const storageOversize = held.storageOversize.filter(
    (key) => !TERMINAL_SETTINGS_STORAGE_KEYS.some((item) => item === key)
  )
  for (const key of TERMINAL_SETTINGS_STORAGE_KEYS) {
    // The write and refresh travel on opposite queues. Older shells send no write ID.
    const write = pending.get(key)
    const keep = write && message.storageWriteId !== undefined && write.id > message.storageWriteId
    const value = keep ? write.value : message.storage?.[key]
    if (!keep) {
      pending.delete(key)
      if (message.storageOversize?.includes(key)) {
        storageOversize.push(key)
      }
    }
    if (value === null || value === undefined) {
      delete storage[key]
    } else {
      storage[key] = value
    }
  }
  return { storage, storageOversize }
}
