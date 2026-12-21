import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from './mirrored-storage-keys'
import { snapTerminalTextScale } from '../terminal/preferences/terminal-text-scales'
import {
  readTerminalFontStyle,
  type TerminalFontStyle
} from '../terminal/preferences/terminal-font-style'

const PINS_PREFIX = 'orca:pins:'
// Push-service consent is independent of legacy socket notifications.
const NOTIF_KEY = 'orca:pushServiceNotificationsEnabled'

export type PushNotificationsPreference = {
  readonly value: boolean | null
  readonly loaded: boolean
}

// Null means no onboarding choice; false includes explicit Not now or disabling later.
export async function readPushNotificationsPreference(): Promise<PushNotificationsPreference> {
  try {
    const raw = await AsyncStorage.getItem(NOTIF_KEY)
    return { value: raw === null ? null : raw === 'true', loaded: true }
  } catch {
    return { value: null, loaded: false }
  }
}

// Default off so background events cannot request OS permission; only user actions may do that.
export async function loadPushNotificationsEnabled(): Promise<boolean> {
  const preference = await readPushNotificationsPreference()
  return preference.value ?? false
}

export async function savePushNotificationsEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(NOTIF_KEY, String(enabled))
}

const REMOTE_PUSH_HOST_REGISTRATIONS_KEY = 'orca:remotePushHostRegistrations'

// Persist unregister retries: disabling while a host is offline otherwise leaves its gateway token live.
export type RemotePushHostRegistrations = {
  readonly registeredHostIds: readonly string[]
  readonly pendingUnregisterHostIds: readonly string[]
}

const EMPTY_REMOTE_PUSH_HOST_REGISTRATIONS: RemotePushHostRegistrations = {
  registeredHostIds: [],
  pendingUnregisterHostIds: []
}

export async function loadRemotePushHostRegistrations(): Promise<RemotePushHostRegistrations> {
  try {
    const raw = await AsyncStorage.getItem(REMOTE_PUSH_HOST_REGISTRATIONS_KEY)
    if (!raw) {
      return EMPTY_REMOTE_PUSH_HOST_REGISTRATIONS
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      registeredHostIds: stringArray(parsed.registeredHostIds),
      pendingUnregisterHostIds: stringArray(parsed.pendingUnregisterHostIds)
    }
  } catch {
    return EMPTY_REMOTE_PUSH_HOST_REGISTRATIONS
  }
}

export async function saveRemotePushHostRegistrations(
  value: RemotePushHostRegistrations
): Promise<void> {
  await AsyncStorage.setItem(REMOTE_PUSH_HOST_REGISTRATIONS_KEY, JSON.stringify(value))
}

const TEXT_SCALE_KEY = 'orca:terminalTextScale'
const FONT_STYLE_KEY = 'orca:terminalFontStyle'

// Older builds stored 50–200% presets; snap those to the nearest whole point. The fallback is the device default.
function parseTerminalTextScale(raw: string | null, fallback: number): number {
  const parsed = raw === null ? Number.NaN : Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? snapTerminalTextScale(parsed) : fallback
}

function parseTerminalFontStyle(
  raw: string | null,
  fallback: TerminalFontStyle
): TerminalFontStyle {
  try {
    return raw === null ? fallback : readTerminalFontStyle(JSON.parse(raw), fallback)
  } catch {
    return fallback
  }
}

export async function loadTerminalTextScale(fallback: number): Promise<number> {
  try {
    return parseTerminalTextScale(await AsyncStorage.getItem(TEXT_SCALE_KEY), fallback)
  } catch {
    return fallback
  }
}

export async function saveTerminalTextScale(scale: number): Promise<void> {
  const value = String(scale)
  await persistMirrored(TEXT_SCALE_KEY, value)
}

export async function loadTerminalFontStyle(
  fallback: TerminalFontStyle
): Promise<TerminalFontStyle> {
  try {
    return parseTerminalFontStyle(await AsyncStorage.getItem(FONT_STYLE_KEY), fallback)
  } catch {
    return fallback
  }
}

export async function saveTerminalFontStyle(style: TerminalFontStyle): Promise<void> {
  await persistMirrored(FONT_STYLE_KEY, JSON.stringify(style))
}

/** Saved terminal font changes from any screen, so a screen below the one editing them keeps up. */
export function subscribeTerminalFontSettings(
  fallback: { textScale: number; fontStyle: TerminalFontStyle },
  listener: (change: { textScale: number } | { fontStyle: TerminalFontStyle }) => void
): () => void {
  const offScale = subscribeMirroredKey(TEXT_SCALE_KEY, (raw) =>
    listener({ textScale: parseTerminalTextScale(raw, fallback.textScale) })
  )
  const offStyle = subscribeMirroredKey(FONT_STYLE_KEY, (raw) =>
    listener({ fontStyle: parseTerminalFontStyle(raw, fallback.fontStyle) })
  )
  return () => {
    offScale()
    offStyle()
  }
}

const SIDEBAR_WIDTH_KEY = 'orca:hostSidebarWidth'

// Caller also caps this tablet/foldable sidebar against the window to preserve detail space.
export const HOST_SIDEBAR_MIN_WIDTH = 280
export const HOST_SIDEBAR_MAX_WIDTH = 560
export const HOST_SIDEBAR_DEFAULT_WIDTH = 340

export function clampHostSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return HOST_SIDEBAR_DEFAULT_WIDTH
  }
  return Math.min(HOST_SIDEBAR_MAX_WIDTH, Math.max(HOST_SIDEBAR_MIN_WIDTH, Math.round(width)))
}

export async function loadHostSidebarWidth(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(SIDEBAR_WIDTH_KEY)
    if (raw === null) {
      return HOST_SIDEBAR_DEFAULT_WIDTH
    }
    return clampHostSidebarWidth(Number(raw))
  } catch {
    return HOST_SIDEBAR_DEFAULT_WIDTH
  }
}

export async function saveHostSidebarWidth(width: number): Promise<void> {
  const value = String(clampHostSidebarWidth(width))
  await persistMirrored(SIDEBAR_WIDTH_KEY, value)
}

const DOCK_WIDTH_KEY = 'orca:hostDockWidth'

// Match left sidebar bounds; caller caps the dock against window width to preserve terminal space.
export const HOST_DOCK_MIN_WIDTH = 280
export const HOST_DOCK_MAX_WIDTH = 560
export const HOST_DOCK_DEFAULT_WIDTH = 340

export function clampHostDockWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return HOST_DOCK_DEFAULT_WIDTH
  }
  return Math.min(HOST_DOCK_MAX_WIDTH, Math.max(HOST_DOCK_MIN_WIDTH, Math.round(width)))
}

export async function loadHostDockWidth(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(DOCK_WIDTH_KEY)
    if (raw === null) {
      return HOST_DOCK_DEFAULT_WIDTH
    }
    return clampHostDockWidth(Number(raw))
  } catch {
    return HOST_DOCK_DEFAULT_WIDTH
  }
}

export async function saveHostDockWidth(width: number): Promise<void> {
  const value = String(clampHostDockWidth(width))
  await persistMirrored(DOCK_WIDTH_KEY, value)
}

/** Where a web link tapped in terminal output or chat opens; 'ask' shows the link sheet each time. */
export type MobileLinkOpenMode = 'ask' | 'orca-browser' | 'phone-browser'

// The key predates chat links following this choice; renaming it would drop saved choices.
const LINK_OPEN_MODE_KEY = 'orca:terminalLinkOpenMode'
export const DEFAULT_LINK_OPEN_MODE: MobileLinkOpenMode = 'ask'
let linkOpenModeWriteBarrier: Promise<void> | null = null

export async function loadLinkOpenMode(): Promise<MobileLinkOpenMode> {
  await linkOpenModeWriteBarrier
  try {
    const raw = await AsyncStorage.getItem(LINK_OPEN_MODE_KEY)
    return raw === 'ask' || raw === 'phone-browser' || raw === 'orca-browser'
      ? raw
      : DEFAULT_LINK_OPEN_MODE
  } catch {
    return DEFAULT_LINK_OPEN_MODE
  }
}

export function saveLinkOpenMode(mode: MobileLinkOpenMode): Promise<void> {
  const write = (linkOpenModeWriteBarrier ?? Promise.resolve()).then(() =>
    persistMirrored(LINK_OPEN_MODE_KEY, mode)
  )
  const barrier = write.catch(() => undefined)
  linkOpenModeWriteBarrier = barrier
  void barrier.then(() => {
    if (linkOpenModeWriteBarrier === barrier) {
      linkOpenModeWriteBarrier = null
    }
  })
  return write
}

// Where pages the phone draws itself connect from: the paired host's network, or the phone's own.
export type MobileLocalBrowserNetwork = 'host' | 'phone'
// How browser tabs show: frames streamed from the host's browser, or drawn on the phone on one of the networks.
export type MobileBrowserDrawing = 'stream' | MobileLocalBrowserNetwork

const BROWSER_DRAWING_KEY = 'orca:localBrowserNetwork'
export const DEFAULT_BROWSER_DRAWING: MobileBrowserDrawing = 'host'

export async function loadBrowserDrawing(): Promise<MobileBrowserDrawing> {
  try {
    const raw = await AsyncStorage.getItem(BROWSER_DRAWING_KEY)
    return raw === 'stream' || raw === 'host' || raw === 'phone' ? raw : DEFAULT_BROWSER_DRAWING
  } catch {
    return DEFAULT_BROWSER_DRAWING
  }
}

// Saves run in order, so a rejected later write cannot settle before an earlier one's readback (as saveLinkOpenMode).
let browserDrawingWrites: Promise<void> = Promise.resolve()
export function saveBrowserDrawing(drawing: MobileBrowserDrawing): Promise<void> {
  const write = browserDrawingWrites.then(() => persistMirrored(BROWSER_DRAWING_KEY, drawing))
  browserDrawingWrites = write.catch(() => undefined)
  return write
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

export async function loadPinnedIds(hostId: string): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(PINS_PREFIX + hostId)
    if (!raw) {
      return new Set()
    }
    return new Set(stringArray(JSON.parse(raw)))
  } catch {
    return new Set()
  }
}

export async function savePinnedIds(hostId: string, ids: Set<string>): Promise<void> {
  const key = PINS_PREFIX + hostId
  const value = JSON.stringify([...ids])
  await persistMirrored(key, value)
}

export type TerminalSplitLayout = 'auto' | 'side-by-side' | 'stacked'
const TERMINAL_SPLIT_LAYOUT_KEY = 'orca:terminalSplitLayout'
let terminalSplitLayoutWrite: Promise<void> = Promise.resolve()

export async function loadTerminalSplitLayout(): Promise<TerminalSplitLayout> {
  await terminalSplitLayoutWrite
  const raw = await AsyncStorage.getItem(TERMINAL_SPLIT_LAYOUT_KEY)
  return raw === 'side-by-side' || raw === 'stacked' ? raw : 'auto'
}

export function saveTerminalSplitLayout(layout: TerminalSplitLayout): Promise<void> {
  const write = terminalSplitLayoutWrite.then(() =>
    persistMirrored(TERMINAL_SPLIT_LAYOUT_KEY, layout)
  )
  terminalSplitLayoutWrite = write.catch((error: unknown) => {
    console.warn('Terminal split layout could not be saved', error)
  })
  return write
}
