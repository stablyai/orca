import AsyncStorage from '@react-native-async-storage/async-storage'
import { createStoredSetting } from './create-stored-setting'
import { persistMirrored, subscribeMirroredKey } from './mirrored-storage-keys'
import { snapTerminalTextScale } from '../terminal/preferences/terminal-text-scales'
import {
  readTerminalFontStyle,
  type TerminalFontStyle
} from '../terminal/preferences/terminal-font-style'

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

export const { load: loadHostSidebarWidth, save: saveHostSidebarWidth } =
  createStoredSetting<number>({
    key: 'orca:hostSidebarWidth',
    decode: (raw) =>
      raw === null ? HOST_SIDEBAR_DEFAULT_WIDTH : clampHostSidebarWidth(Number(raw)),
    encode: (width) => String(clampHostSidebarWidth(width)),
    write: persistMirrored
  })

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

export const { load: loadHostDockWidth, save: saveHostDockWidth } = createStoredSetting<number>({
  key: 'orca:hostDockWidth',
  decode: (raw) => (raw === null ? HOST_DOCK_DEFAULT_WIDTH : clampHostDockWidth(Number(raw))),
  encode: (width) => String(clampHostDockWidth(width)),
  write: persistMirrored
})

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

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function pinnedIds(hostId: string) {
  return createStoredSetting<Set<string>>({
    key: `orca:pins:${hostId}`,
    decode: (raw) => new Set(raw ? stringArray(JSON.parse(raw)) : []),
    encode: (ids) => JSON.stringify([...ids]),
    write: persistMirrored
  })
}

export function loadPinnedIds(hostId: string): Promise<Set<string>> {
  return pinnedIds(hostId).load()
}

export function savePinnedIds(hostId: string, ids: Set<string>): Promise<void> {
  return pinnedIds(hostId).save(ids)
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

/** Resources opened from a workspace: that workspace's own usage, or every workspace on its host. */
export type FleetResourcesScope = 'workspace' | 'all'

const FLEET_RESOURCES_SCOPE_KEY = 'orca:fleetResourcesScope'

/** Null until this device picks one. */
export async function loadFleetResourcesScope(): Promise<FleetResourcesScope | null> {
  try {
    const raw = await AsyncStorage.getItem(FLEET_RESOURCES_SCOPE_KEY)
    return raw === 'workspace' || raw === 'all' ? raw : null
  } catch {
    return null
  }
}

export function saveFleetResourcesScope(scope: FleetResourcesScope): Promise<void> {
  // Mirrored: the Resources page runs inside the app's page shell.
  return persistMirrored(FLEET_RESOURCES_SCOPE_KEY, scope)
}

/** What Home's Fleet tab shows: each coordinator's hosts, or CPU and memory on every host. */
export type HomeFleetView = 'hosts' | 'resources'

const HOME_FLEET_VIEW_KEY = 'orca:homeFleetView'
const HOME_FLEET_COORDINATOR_KEY = 'orca:homeFleetCoordinator'

export async function loadHomeFleetView(): Promise<HomeFleetView> {
  try {
    return (await AsyncStorage.getItem(HOME_FLEET_VIEW_KEY)) === 'resources' ? 'resources' : 'hosts'
  } catch {
    return 'hosts'
  }
}

export async function saveHomeFleetView(view: HomeFleetView): Promise<void> {
  await AsyncStorage.setItem(HOME_FLEET_VIEW_KEY, view)
}

/** The paired computer whose Fleet the tab last showed; null when none was picked. */
export async function loadHomeFleetCoordinator(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(HOME_FLEET_COORDINATOR_KEY)
  } catch {
    return null
  }
}

export async function saveHomeFleetCoordinator(hostId: string): Promise<void> {
  await AsyncStorage.setItem(HOME_FLEET_COORDINATOR_KEY, hostId)
}

const RELAY_BACKGROUND_GRACE_KEY = 'orca:relayBackgroundGraceMs'
const DEFAULT_RELAY_BACKGROUND_GRACE_MS = 30_000
const MAX_STORED_RELAY_BACKGROUND_GRACE_MS = 5 * 60_000
let cachedRelayBackgroundGraceMs = DEFAULT_RELAY_BACKGROUND_GRACE_MS
let relayBackgroundGraceLoad: Promise<number> | null = null

function parseRelayBackgroundGraceMs(raw: string | null): number {
  const parsed = raw === null ? Number.NaN : Number(raw)
  if (!Number.isFinite(parsed)) {
    return DEFAULT_RELAY_BACKGROUND_GRACE_MS
  }
  return Math.min(
    MAX_STORED_RELAY_BACKGROUND_GRACE_MS,
    Math.max(DEFAULT_RELAY_BACKGROUND_GRACE_MS, Math.round(parsed))
  )
}

export function getCachedRelayBackgroundGraceMs(): number {
  return cachedRelayBackgroundGraceMs
}

export function loadRelayBackgroundGraceMs(): Promise<number> {
  relayBackgroundGraceLoad ??= AsyncStorage.getItem(RELAY_BACKGROUND_GRACE_KEY)
    .then((raw) => {
      cachedRelayBackgroundGraceMs = parseRelayBackgroundGraceMs(raw)
      return cachedRelayBackgroundGraceMs
    })
    .catch(() => cachedRelayBackgroundGraceMs)
  return relayBackgroundGraceLoad
}
