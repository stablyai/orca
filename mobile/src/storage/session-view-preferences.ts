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
const MAX_PENDING_OVERRIDE_SCOPES = 50
const PENDING_OVERRIDE_RETRY_DELAYS_MS = [250, 1_000, 3_000, 10_000] as const

// Default to terminal; native chat is opt-in.
export const DEFAULT_SESSION_VIEW: MobileSessionView = 'terminal'

type PendingOverrideScope = {
  hostId: string
  worktreeId: string
  overrides: Map<string, { view: MobileSessionView; revision: number }>
  retryTimer: ReturnType<typeof setTimeout> | null
  retryAttempt: number
  retryable: boolean
  requireDeviceStore: boolean
  inFlightFlush: Promise<ScopeFlushResult> | null
}

type ScopeFlushSource = 'write' | 'retry' | 'flush'

type ScopeFlushResult =
  | { ok: true; preference: SessionViewOverridesPreference | null }
  | { ok: false; error: Error; preference: SessionViewOverridesPreference | null }

let defaultViewWriteBarrier = Promise.resolve()
const overrideUpdateBarriers = new Map<string, Promise<void>>()
const pendingOverrideScopes = new Map<string, PendingOverrideScope>()
let nextOverrideRevision = 0
let flushOnHideInstalled = false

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
    return {
      overrides: new Map(),
      loaded: false,
      ...(row ? { row: { ...row, state: 'unread' } } : {})
    }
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

function dropOldestKey<K>(map: Map<K, unknown>): K | undefined {
  const oldest = map.keys().next().value
  if (oldest !== undefined) {
    map.delete(oldest)
  }
  return oldest
}

// Closed tabs never clear their entries, so the oldest choices go first to stay under the page-storage cap.
function boundedSessionViewOverrides(
  overrides: ReadonlyMap<string, MobileSessionView>,
  updates: Iterable<readonly [string, MobileSessionView]>
): { value: string; overrides: Map<string, MobileSessionView> } {
  const next = new Map(overrides)
  // Re-inserted so the map's order is oldest choice first, which is what the cap drops.
  for (const [tabId, view] of updates) {
    next.delete(tabId)
    next.set(tabId, view)
  }
  while (next.size > MAX_SESSION_VIEW_OVERRIDES) {
    dropOldestKey(next)
  }
  let value = JSON.stringify(Object.fromEntries(next))
  while (next.size > 1 && value.length > PAGE_STORAGE_MAX_VALUE_CHARS) {
    dropOldestKey(next)
    value = JSON.stringify(Object.fromEntries(next))
  }
  return { value, overrides: next }
}

function clearScopeTimer(scope: PendingOverrideScope): void {
  if (scope.retryTimer !== null) {
    clearTimeout(scope.retryTimer)
    scope.retryTimer = null
  }
}

function flushPendingOnHide(): void {
  if (document.visibilityState !== 'hidden') {
    return
  }
  for (const scope of pendingOverrideScopes.values()) {
    if (scope.retryable) {
      void flushPendingSessionViewOverrides(scope.hostId, scope.worktreeId)
    }
  }
}

function recordPendingOverride(
  key: string,
  hostId: string,
  worktreeId: string,
  tabId: string,
  view: MobileSessionView
): void {
  if (!flushOnHideInstalled && typeof document !== 'undefined') {
    flushOnHideInstalled = true
    document.addEventListener('visibilitychange', flushPendingOnHide)
  }
  let scope = pendingOverrideScopes.get(key)
  if (scope) {
    pendingOverrideScopes.delete(key)
    pendingOverrideScopes.set(key, scope)
  } else {
    while (pendingOverrideScopes.size >= MAX_PENDING_OVERRIDE_SCOPES) {
      const oldest = pendingOverrideScopes.values().next().value
      if (!oldest) {
        break
      }
      clearScopeTimer(oldest)
      dropOldestKey(pendingOverrideScopes)
    }
    scope = {
      hostId,
      worktreeId,
      overrides: new Map(),
      retryTimer: null,
      retryAttempt: 0,
      retryable: true,
      requireDeviceStore: false,
      inFlightFlush: null
    }
    pendingOverrideScopes.set(key, scope)
  }
  scope.overrides.delete(tabId)
  scope.overrides.set(tabId, { view, revision: ++nextOverrideRevision })
  while (scope.overrides.size > MAX_SESSION_VIEW_OVERRIDES) {
    dropOldestKey(scope.overrides)
  }
  clearScopeTimer(scope)
  scope.retryAttempt = 0
  scope.retryable = true
  scope.requireDeviceStore ||= sessionViewRow(hostId, worktreeId) !== null
}

export function readPendingSessionViewOverrides(
  hostId: string,
  worktreeId: string
): Map<string, MobileSessionView> {
  return applyPendingOverrides(sessionViewOverridesKey(hostId, worktreeId), new Map())
}

function applyPendingOverrides(
  key: string,
  overrides: Map<string, MobileSessionView>
): Map<string, MobileSessionView> {
  for (const [tabId, entry] of pendingOverrideScopes.get(key)?.overrides ?? []) {
    overrides.delete(tabId)
    overrides.set(tabId, entry.view)
  }
  return overrides
}

function scheduleRetry(key: string, scope: PendingOverrideScope, source: ScopeFlushSource): void {
  const delay = PENDING_OVERRIDE_RETRY_DELAYS_MS[scope.retryAttempt]
  if (
    delay === undefined ||
    !scope.retryable ||
    scope.overrides.size === 0 ||
    pendingOverrideScopes.get(key) !== scope ||
    (source === 'flush' && scope.retryTimer !== null)
  ) {
    return
  }
  clearScopeTimer(scope)
  scope.retryAttempt += 1
  scope.retryTimer = setTimeout(() => {
    scope.retryTimer = null
    if (pendingOverrideScopes.get(key) === scope && scope.retryable) {
      void enqueueScopeFlush(key, 'retry')
    }
  }, delay)
}

function dropScope(key: string, scope: PendingOverrideScope): void {
  clearScopeTimer(scope)
  pendingOverrideScopes.delete(key)
}

function toSaveError(error?: unknown): Error {
  return error instanceof Error ? error : new Error('Session view override could not be saved')
}

function isRetryableWriteFailure(
  result: Awaited<ReturnType<PageDeviceStore['write']>> | undefined
): boolean {
  return (
    result === undefined ||
    (!result.written && (result.refusal === 'unavailable' || result.refusal === 'over-cap'))
  )
}

async function attemptScopeFlush(key: string, source: ScopeFlushSource): Promise<ScopeFlushResult> {
  const scope = pendingOverrideScopes.get(key)
  if (!scope || scope.overrides.size === 0) {
    if (scope) {
      dropScope(key, scope)
    }
    return { ok: true, preference: null }
  }
  if (source === 'write') {
    clearScopeTimer(scope)
    scope.retryAttempt = 0
  }
  const current = await readSessionViewOverridesStorage(scope.hostId, scope.worktreeId)
  const evicted = (error?: unknown): ScopeFlushResult => ({
    ok: false,
    error: toSaveError(error),
    preference: null
  })
  if (pendingOverrideScopes.get(key) !== scope) {
    return evicted()
  }
  if (scope.overrides.size === 0) {
    dropScope(key, scope)
    return {
      ok: true,
      preference: { overrides: new Map(current.overrides), loaded: current.loaded }
    }
  }
  // Snapshot after the read so toggles arriving mid-read coalesce into one write.
  const snapshot = [...scope.overrides.entries()]
  const snapshotRevisions = new Map(snapshot.map(([tabId, entry]) => [tabId, entry.revision]))
  if (current.row) {
    scope.requireDeviceStore = true
  }
  const fail = (error: Error, retryable: boolean): ScopeFlushResult => {
    const hasNewerPending = [...scope.overrides.entries()].some(
      ([tabId, entry]) => snapshotRevisions.get(tabId) !== entry.revision
    )
    if (retryable || !hasNewerPending) {
      scope.retryable = retryable
    }
    if (scope.retryable) {
      scheduleRetry(key, scope, source)
    } else {
      clearScopeTimer(scope)
    }
    return {
      ok: false,
      error,
      preference: {
        overrides: applyPendingOverrides(key, new Map(current.overrides)),
        loaded: current.loaded
      }
    }
  }
  // Read failure must not replace saved siblings with a partial map or leave an unread row to override AsyncStorage.
  if (
    !current.loaded ||
    current.row?.state === 'unread' ||
    (scope.requireDeviceStore && !current.row)
  ) {
    return fail(new Error('Session view overrides could not be read'), true)
  }
  const { value, overrides: nextOverrides } = boundedSessionViewOverrides(
    current.overrides,
    snapshot.map(([tabId, entry]) => [tabId, entry.view] as const)
  )
  const { row } = current
  let kept: Awaited<ReturnType<PageDeviceStore['write']>> | undefined
  try {
    kept = await row?.store.write('draft', [{ key: row.key, value: encodeDeviceStoreValue(value) }])
  } catch (error) {
    return pendingOverrideScopes.get(key) === scope
      ? fail(toSaveError(error), true)
      : evicted(error)
  }
  if (pendingOverrideScopes.get(key) !== scope) {
    return evicted()
  }
  // A row left as it was would win over this choice at the next read.
  if (kept?.written === false && row?.state === 'held') {
    return fail(toSaveError(), isRetryableWriteFailure(kept))
  }
  let stored: string | null = null
  try {
    stored = await persistMirroredReadBack(key, value)
  } catch (error) {
    if (pendingOverrideScopes.get(key) !== scope) {
      return evicted(error)
    }
    // Once the device-store row committed, it already wins over AsyncStorage on every read; retrying would risk overwriting a newer Home pick.
    if (kept?.written !== true) {
      return fail(toSaveError(error), true)
    }
  }
  if (pendingOverrideScopes.get(key) !== scope) {
    return evicted()
  }
  if (kept?.written !== true && stored !== value) {
    return fail(toSaveError(), isRetryableWriteFailure(kept))
  }
  for (const [tabId, entry] of snapshot) {
    if (scope.overrides.get(tabId)?.revision === entry.revision) {
      scope.overrides.delete(tabId)
    }
  }
  scope.retryAttempt = 0
  if (scope.overrides.size === 0) {
    dropScope(key, scope)
  }
  applyPendingOverrides(key, nextOverrides)
  return { ok: true, preference: { overrides: nextOverrides, loaded: true } }
}

async function enqueueScopeFlush(key: string, source: ScopeFlushSource): Promise<ScopeFlushResult> {
  const scope = pendingOverrideScopes.get(key)
  if (source !== 'write' && scope?.inFlightFlush) {
    return scope.inFlightFlush
  }
  const previous = overrideUpdateBarriers.get(key) ?? Promise.resolve()
  const flush = previous.then(() => attemptScopeFlush(key, source))
  if (scope) {
    scope.inFlightFlush = flush
  }
  const barrier = flush.then(
    () => undefined,
    () => undefined
  )
  overrideUpdateBarriers.set(key, barrier)
  try {
    return await flush
  } finally {
    if (scope && scope.inFlightFlush === flush) {
      scope.inFlightFlush = null
    }
    if (overrideUpdateBarriers.get(key) === barrier) {
      overrideUpdateBarriers.delete(key)
    }
  }
}

export async function flushPendingSessionViewOverrides(
  hostId: string,
  worktreeId: string
): Promise<boolean> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  const scope = pendingOverrideScopes.get(key)
  if (scope?.inFlightFlush) {
    return (await scope.inFlightFlush).ok
  }
  return scope?.retryable ? (await enqueueScopeFlush(key, 'flush')).ok : !scope
}

// Distinguish empty preferences from unavailable storage.
export async function readSessionViewOverridesPreference(
  hostId: string,
  worktreeId: string
): Promise<SessionViewOverridesPreference> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  const activeScope = pendingOverrideScopes.get(key)
  const activeFlush = activeScope?.inFlightFlush ? await activeScope.inFlightFlush : null
  if (activeFlush?.preference) {
    return activeFlush.preference
  }
  await overrideUpdateBarriers.get(key)
  const flushed = pendingOverrideScopes.get(key)?.retryable
    ? await enqueueScopeFlush(key, 'flush')
    : null
  if (flushed?.preference) {
    return flushed.preference
  }
  const { overrides, loaded } = await readSessionViewOverridesStorage(hostId, worktreeId)
  return { overrides: applyPendingOverrides(key, overrides), loaded }
}

// Apply one mutation without replacing another mount’s sibling overrides.
export async function updateSessionViewOverride(
  hostId: string,
  worktreeId: string,
  tabId: string,
  view: MobileSessionView
): Promise<void> {
  const key = sessionViewOverridesKey(hostId, worktreeId)
  recordPendingOverride(key, hostId, worktreeId, tabId, view)
  const result = await enqueueScopeFlush(key, 'write')
  if (!result.ok) {
    throw result.error
  }
}

export function resetSessionViewOverridesForTests(): void {
  for (const scope of pendingOverrideScopes.values()) {
    clearScopeTimer(scope)
  }
  pendingOverrideScopes.clear()
  overrideUpdateBarriers.clear()
  nextOverrideRevision = 0
}
