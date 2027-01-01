import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, persistMirroredReadBack } from './mirrored-storage-keys'
import type { AgentLaunchSurface } from '#shared/agent-launch/contracts/agent-launch-surface'
import { isNativeChatSupportedAgent } from '#shared/native-chat/native-chat-agent-support'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { draftStoreKey } from '../drafts/durable-draft-rows'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

export type MobileSessionView = 'terminal' | 'chat'

export const DEFAULT_SESSION_VIEW_KEY = 'orca:defaultSessionView'
const NATIVE_CHAT_TABS_PREFIX = 'orca:nativeChatTabs:'
const MAX_SESSION_VIEW_OVERRIDES = 100

// Default to terminal; native chat is opt-in.
export const DEFAULT_SESSION_VIEW: MobileSessionView = 'terminal'

let defaultViewWriteBarrier = Promise.resolve()
const overrideUpdateBarriers = new Map<string, Promise<void>>()

export function sessionViewOverridesKey(hostId: string, worktreeId: string): string {
  return `${NATIVE_CHAT_TABS_PREFIX}${encodeURIComponent(hostId)}:${encodeURIComponent(worktreeId)}`
}

function enqueueDefaultViewWrite(save: () => Promise<void>): Promise<void> {
  const write = defaultViewWriteBarrier.then(save)
  defaultViewWriteBarrier = write.catch(() => undefined)
  return write
}

type DefaultSessionViewPreference = {
  readonly value: MobileSessionView | null
  readonly loaded: boolean
  readonly hasStoredValue: boolean
}

export async function readDefaultSessionViewPreference(): Promise<DefaultSessionViewPreference> {
  await defaultViewWriteBarrier
  try {
    const raw = await AsyncStorage.getItem(DEFAULT_SESSION_VIEW_KEY)
    return {
      value: raw === 'chat' || raw === 'terminal' ? raw : null,
      loaded: true,
      hasStoredValue: raw !== null
    }
  } catch {
    return { value: null, loaded: false, hasStoredValue: false }
  }
}

export async function loadDefaultSessionView(): Promise<MobileSessionView> {
  return (await readDefaultSessionViewPreference()).value ?? DEFAULT_SESSION_VIEW
}

/** The view to ask the host for on an agent tab this phone starts, so a chat here opens as a chat on the desktop too. */
export async function hostViewModeForNewAgentTab(
  agent: string | null | undefined
): Promise<'chat' | undefined> {
  if (!isNativeChatSupportedAgent(agent)) {
    return undefined
  }
  return (await loadDefaultSessionView()) === 'chat' ? 'chat' : undefined
}

export function saveDefaultSessionView(view: MobileSessionView): Promise<void> {
  return enqueueDefaultViewWrite(() => persistMirrored(DEFAULT_SESSION_VIEW_KEY, view))
}

export const NEW_AGENT_SURFACE_KEY = 'orca:newAgentSurface'

/** An unset launch pick inherits the host's defaults, unless setup's choice was the terminal. */
export async function loadNewAgentSurface(): Promise<AgentLaunchSurface | null> {
  await defaultViewWriteBarrier
  try {
    const raw = await AsyncStorage.getItem(NEW_AGENT_SURFACE_KEY)
    if (raw === 'chat' || raw === 'terminal') {
      return raw
    }
    const view = await AsyncStorage.getItem(DEFAULT_SESSION_VIEW_KEY)
    return view === 'terminal' ? view : null
  } catch {
    return null
  }
}

export function saveNewAgentSurface(surface: AgentLaunchSurface | null): Promise<void> {
  return enqueueDefaultViewWrite(() => persistMirrored(NEW_AGENT_SURFACE_KEY, surface))
}

/** What Settings shows and the launcher starts; a CLI pick in the New Tab sheet alone doesn't undo Chat UI. */
export async function loadPhoneAgentSurface(): Promise<AgentLaunchSurface | null> {
  const picked = await loadNewAgentSurface()
  return (await loadDefaultSessionView()) === 'chat' ? 'chat' : picked
}

export async function loadSettingsDefaultSessionView(): Promise<MobileSessionView> {
  return (await loadPhoneAgentSurface()) ?? DEFAULT_SESSION_VIEW
}

export function saveSettingsDefaultSessionView(view: MobileSessionView): Promise<void> {
  return enqueueDefaultViewWrite(async () => {
    await persistMirrored(NEW_AGENT_SURFACE_KEY, view)
    await persistMirrored(DEFAULT_SESSION_VIEW_KEY, view)
  })
}

export type SessionViewOverridesPreference = {
  overrides: Map<string, MobileSessionView>
  loaded: boolean
}

type SessionViewRow = { store: PageDeviceStore; key: string; state: 'held' | 'empty' | 'unread' }

// Home's page can't reach `sessionViewOverridesKey`, so pages also keep the choices in the computer's own row.
function sessionViewRow(hostId: string, worktreeId: string) {
  const store = readPageDeviceStore(hostId)
  return store?.available() ? { store, key: draftStoreKey('sessionView', worktreeId, '') } : null
}

async function readSessionViewOverridesStorage(
  hostId: string,
  worktreeId: string
): Promise<SessionViewOverridesPreference & { row?: SessionViewRow }> {
  const row = sessionViewRow(hostId, worktreeId)
  try {
    const [raw, kept] = await Promise.all([
      AsyncStorage.getItem(sessionViewOverridesKey(hostId, worktreeId)),
      row?.store.read('draft', [row.key])
    ])
    const stored = kept?.status === 'ok' ? (kept.values[0] ?? null) : null
    const value = stored ? decodeDeviceStoreValue(stored) : null
    const overrides = parseSessionViewOverrides(raw)
    // Re-inserted, so the row's order stays the order the choices were made in.
    for (const [tabId, view] of parseSessionViewOverrides(typeof value === 'string' ? value : '')) {
      overrides.delete(tabId)
      overrides.set(tabId, view)
    }
    const state = kept?.status === 'unavailable' ? 'unread' : stored === null ? 'empty' : 'held'
    // Home's page has the row alone, so there an unreadable one is not an empty one.
    const loaded = state !== 'unread' || row?.store.followOtherPages === undefined
    return { overrides, loaded, ...(row ? { row: { ...row, state } } : {}) }
  } catch {
    return { overrides: new Map(), loaded: false }
  }
}

export function parseSessionViewOverrides(
  raw: string | null | undefined
): Map<string, MobileSessionView> {
  if (!raw) {
    return new Map()
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return new Map()
  }
  if (Array.isArray(parsed)) {
    return new Map(
      parsed.filter((id): id is string => typeof id === 'string').map((id) => [id, 'chat' as const])
    )
  }
  if (parsed && typeof parsed === 'object') {
    return new Map(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, MobileSessionView] =>
          entry[1] === 'terminal' || entry[1] === 'chat'
      )
    )
  }
  return new Map()
}

// Closed tabs never clear their entries, so the oldest choices go first to stay under the page-storage cap.
function boundedSessionViewOverrides(
  overrides: Map<string, MobileSessionView>,
  tabId: string,
  view: MobileSessionView
): string {
  // Re-inserted so the map's order is oldest choice first, which is what the cap drops.
  overrides.delete(tabId)
  overrides.set(tabId, view)
  const dropOldest = () => {
    const oldest = overrides.keys().next().value
    if (oldest !== undefined) {
      overrides.delete(oldest)
    }
  }
  while (overrides.size > MAX_SESSION_VIEW_OVERRIDES) {
    dropOldest()
  }
  let value = JSON.stringify(Object.fromEntries(overrides))
  while (overrides.size > 1 && value.length > PAGE_STORAGE_MAX_VALUE_CHARS) {
    dropOldest()
    value = JSON.stringify(Object.fromEntries(overrides))
  }
  return value
}

// Distinguish empty preferences from unavailable storage.
export async function readSessionViewOverridesPreference(
  hostId: string,
  worktreeId: string
): Promise<SessionViewOverridesPreference> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  await overrideUpdateBarriers.get(key)
  const { overrides, loaded } = await readSessionViewOverridesStorage(hostId, worktreeId)
  return { overrides, loaded }
}

// Apply one mutation without replacing another mount’s sibling overrides.
export async function updateSessionViewOverride(
  hostId: string,
  worktreeId: string,
  tabId: string,
  view: MobileSessionView
): Promise<void> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  const previous = overrideUpdateBarriers.get(key) ?? Promise.resolve()
  const update = previous.then(async () => {
    const current = await readSessionViewOverridesStorage(hostId, worktreeId)
    // Read failure must not replace saved siblings with a partial map or leave an unread row to override AsyncStorage.
    if (!current.loaded || current.row?.state === 'unread') {
      throw new Error('Session view overrides could not be read')
    }
    const value = boundedSessionViewOverrides(current.overrides, tabId, view)
    const { row } = current
    const kept = await row?.store.write('draft', [
      { key: row.key, value: encodeDeviceStoreValue(value) }
    ])
    // A row left as it was would win over this choice at the next read.
    if (kept?.written === false && row?.state === 'held') {
      throw new Error('Session view override could not be saved')
    }
    const stored = await persistMirroredReadBack(key, value)
    if (kept?.written !== true && stored !== value) {
      throw new Error('Session view override could not be saved')
    }
  })
  const barrier = update.catch(() => undefined)
  overrideUpdateBarriers.set(key, barrier)
  try {
    await update
  } finally {
    if (overrideUpdateBarriers.get(key) === barrier) {
      overrideUpdateBarriers.delete(key)
    }
  }
}
