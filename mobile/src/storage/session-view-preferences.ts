import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored } from './mirrored-storage-keys'
import type { AgentLaunchSurface } from '../../../src/shared/agent-launch/contracts/agent-launch-surface'
import { isNativeChatSupportedAgent } from '../../../src/shared/native-chat/native-chat-agent-support'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

export type MobileSessionView = 'terminal' | 'chat'

<<<<<<< HEAD
export const DEFAULT_SESSION_VIEW_KEY = 'topo:defaultSessionView'
const NATIVE_CHAT_TABS_PREFIX = 'topo:nativeChatTabs:'
=======
export const DEFAULT_SESSION_VIEW_KEY = 'orca:defaultSessionView'
const NATIVE_CHAT_TABS_PREFIX = 'orca:nativeChatTabs:'
const MAX_SESSION_VIEW_OVERRIDES = 100
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

// Default to terminal; native chat is opt-in.
export const DEFAULT_SESSION_VIEW: MobileSessionView = 'terminal'

let defaultViewWriteBarrier = Promise.resolve()
const overrideUpdateBarriers = new Map<string, Promise<void>>()

function sessionViewOverridesKey(hostId: string, worktreeId: string): string {
  return `${NATIVE_CHAT_TABS_PREFIX}${encodeURIComponent(hostId)}:${encodeURIComponent(worktreeId)}`
}

function enqueueDefaultViewWrite(save: () => Promise<void>): Promise<void> {
  const write = defaultViewWriteBarrier.then(save)
  defaultViewWriteBarrier = write.catch(() => undefined)
  return write
}

export type DefaultSessionViewPreference = {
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

export const NEW_AGENT_SURFACE_KEY = 'topo:newAgentSurface'

/** An unset launch pick inherits the host's defaults. */
export async function loadNewAgentSurface(): Promise<AgentLaunchSurface | null> {
  await defaultViewWriteBarrier
  try {
    const raw = await AsyncStorage.getItem(NEW_AGENT_SURFACE_KEY)
    return raw === 'chat' || raw === 'terminal' ? raw : null
  } catch {
    return null
  }
}

export function saveNewAgentSurface(surface: AgentLaunchSurface | null): Promise<void> {
  return enqueueDefaultViewWrite(() => persistMirrored(NEW_AGENT_SURFACE_KEY, surface))
}

export async function loadSettingsDefaultSessionView(): Promise<MobileSessionView> {
  return (await loadNewAgentSurface()) ?? loadDefaultSessionView()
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

async function readSessionViewOverridesStorage(
  key: string
): Promise<SessionViewOverridesPreference> {
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(key)
  } catch {
    return { overrides: new Map(), loaded: false }
  }
  if (!raw) {
    return { overrides: new Map(), loaded: true }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return { overrides: new Map(), loaded: true }
  }
  if (Array.isArray(parsed)) {
    return {
      overrides: new Map(
        parsed
          .filter((id): id is string => typeof id === 'string')
          .map((id) => [id, 'chat' as const])
      ),
      loaded: true
    }
  }
  if (parsed && typeof parsed === 'object') {
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, MobileSessionView] =>
        entry[1] === 'terminal' || entry[1] === 'chat'
    )
    return { overrides: new Map(entries), loaded: true }
  }
  return { overrides: new Map(), loaded: true }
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

// Scope overrides by host/worktree so colliding tab ids cannot activate another host’s transcript watcher.
export async function loadSessionViewOverrides(
  hostId: string,
  worktreeId: string
): Promise<Map<string, MobileSessionView>> {
  return (await readSessionViewOverridesPreference(hostId, worktreeId)).overrides
}

// Distinguish empty preferences from unavailable storage.
export async function readSessionViewOverridesPreference(
  hostId: string,
  worktreeId: string
): Promise<SessionViewOverridesPreference> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  await overrideUpdateBarriers.get(key)
  return readSessionViewOverridesStorage(key)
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
    const current = await readSessionViewOverridesStorage(key)
    // Read failure must not replace saved siblings with a partial map containing only this tab.
    if (!current.loaded) {
      throw new Error('Session view overrides could not be read')
    }
    await persistMirrored(key, boundedSessionViewOverrides(current.overrides, tabId, view))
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
