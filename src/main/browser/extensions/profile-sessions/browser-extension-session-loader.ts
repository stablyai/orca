import { session } from 'electron'
import { holdBrowserSessionRequestGate } from '../../sessions/requests/browser-session-request-gate'
import {
  registerBrowserSessionFramePreload,
  unregisterBrowserSessionFramePreload
} from '../../sessions/browser-session-frame-preloads'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import type { InstalledBrowserExtension } from '#shared/browser/extensions/browser-extension-types'
import { isBrowserExtensionSupportEnabled } from '../browser-extension-support'
import { getBrowserExtensionInstallStore } from '../installation/browser-extension-install-store'
import { retireBrowserExtensionProfileStorage } from '../profile-storage/browser-extension-retired-profile-storage'
import { forgetBrowserExtensionProfileData } from '../profile-storage/browser-extension-profile-data-forget'
import {
  attachBrowserExtensionApiHostToSession,
  forgetBrowserExtensionContexts
} from '../api-runtime/browser-extension-api-host'
import type { BrowserExtensionLoadKind } from './browser-extension-runtime-lifecycle'
import { removeUninstalledBrowserExtensionData } from '../profile-storage/browser-extension-data-removal'
import {
  clearBrowserExtensionLoadFailure,
  forgetBrowserExtensionLoadFailures
} from './browser-extension-load-errors'
import {
  BROWSER_EXTENSION_PROFILE_UNAVAILABLE,
  BrowserExtensionProfileLoads,
  throwIfBrowserExtensionLoadCancelled
} from './browser-extension-profile-loads'
import { removeBrowserExtensionFromSession } from './browser-extension-worker-registration'
import * as idleKeptState from './browser-extension-idle-kept-state'
import {
  loadBrowserExtensionIntoSession,
  loadInstalledBrowserExtensionIntoSession
} from './browser-extension-session-load'
import { noteBrowserExtensionLoadEnded } from './browser-extension-session-presence'

type ProfileSessionState = {
  profile: BrowserSessionProfile
  session: Electron.Session
  enabledExtensionIds: string[]
  hooksAttached: boolean
  /** The attach's sweep and loads; later loads wait for it. */
  loading: Promise<void>
  /** Until `loading` settles, when the attach had extensions to load. */
  loadingExtensions: boolean
  loads: BrowserExtensionProfileLoads
}

/** Per-session services and per-extension restart restore, supplied by browser-extension-startup. */
export type BrowserExtensionSessionHooks = {
  attached: (sess: Electron.Session, profileId: string, enabledExtensionIds: string[]) => void
  /** Runs after each startup load; resolves when restored state is back in place. */
  loaded: (
    sess: Electron.Session,
    profileId: string,
    extension: Electron.Extension
  ) => Promise<void>
  /** A startup load that failed or was cancelled. */
  notLoaded: (sess: Electron.Session, profileId: string, extensionId: string) => void
  /** Extensions turned off: undo what `attached` added to the request path. */
  detached: (sess: Electron.Session) => void
  /** Extensions uninstalled since this session last ran; returns the ones it turned off. */
  uninstalled: (profileId: string, extensionIds: ReadonlySet<string>) => ReadonlySet<string>
}

let sessionHooks: BrowserExtensionSessionHooks | null = null

export function setBrowserExtensionSessionHooks(hooks: BrowserExtensionSessionHooks): void {
  sessionHooks = hooks
  // Backfill sessions attached before deferred extension startup installed hooks.
  for (const state of stateByProfileId.values()) {
    if (!state.hooksAttached) {
      state.hooksAttached = true
      hooks.attached(state.session, state.profile.id, state.enabledExtensionIds)
    }
  }
}

const stateByProfileId = new Map<string, ProfileSessionState>()
/** Attached profiles by partition, so a page's partition finds its profile without a scan. */
const profileIdByPartition = new Map<string, string>()
/** Profiles whose last page closed and whose extensions are unloading; done once reattach settles. */
const unloadingByProfileId = new Map<string, Promise<void>>()
const reattachRequestedProfileIds = new Set<string>()
const PRELOAD_FILE_NAME = 'browser-extension-preload.js'
const PRELOAD_ID = 'orca-browser-extension-frame'

/** Session setup hook for a profile (local, or an SSH or This-device page's): wire the host, register the preload, load what's enabled. */
export function attachBrowserExtensionsToProfileSession(
  profile: BrowserSessionProfile,
  enabledExtensionIds: string[]
): Electron.Session | null {
  if (!isBrowserExtensionSupportEnabled() || stateByProfileId.has(profile.id)) {
    return null
  }
  // Loading into a session still being unloaded would be undone by it; reattach once it is done.
  if (unloadingByProfileId.has(profile.id)) {
    reattachRequestedProfileIds.add(profile.id)
    return null
  }
  const sess = session.fromPartition(profile.partition)
  if (!registerBrowserSessionFramePreload(sess, PRELOAD_ID, PRELOAD_FILE_NAME)) {
    console.warn(
      '[browser-extensions] Extension preload is missing; extension APIs are unavailable'
    )
  }
  attachBrowserExtensionApiHostToSession(sess, profile.id)
  const hooksAttached = sessionHooks !== null
  sessionHooks?.attached(sess, profile.id, enabledExtensionIds)
  const kindFor = idleKeptState.settleKeptStateOnAttach(profile.id, enabledExtensionIds)
  const store = getBrowserExtensionInstallStore()
  const loads = new BrowserExtensionProfileLoads()
  // Why not every stale one: a remote page's session clears an old install's data but still loads a reinstall its local profile has on.
  let turnedOff: ReadonlySet<string> = new Set()
  const readable = store.listIfReadable()
  const swept = removeUninstalledBrowserExtensionData(
    sess,
    profile.id,
    readable ? new Set(readable.map((extension) => extension.id)) : null,
    (stale) => {
      turnedOff = sessionHooks?.uninstalled(profile.id, stale) ?? stale
    }
  )
  const startupLoads = enabledExtensionIds.map((extensionId) =>
    loads
      .track(extensionId, async (load) => {
        await swept
        const installed = store.get(extensionId)
        throwIfBrowserExtensionLoadCancelled(load)
        if (!installed || turnedOff.has(extensionId)) {
          return
        }
        const loaded = await loadInstalledBrowserExtensionIntoSession(
          sess,
          profile.id,
          installed,
          kindFor(extensionId),
          load
        )
        await sessionHooks?.loaded(sess, profile.id, loaded)
      })
      .catch((error: unknown) => {
        console.warn(`[browser-extensions] Failed to load ${extensionId}:`, error)
        sessionHooks?.notLoaded(sess, profile.id, extensionId)
      })
      .finally(() => noteBrowserExtensionLoadEnded(sess, extensionId))
  )
  const loading = Promise.all([swept, ...startupLoads])
    .then(() => undefined)
    .catch((error: unknown) => {
      console.warn('[browser-extensions] Could not initialize extension storage:', error)
      throw error
    })
  const state: ProfileSessionState = {
    profile,
    session: sess,
    enabledExtensionIds: enabledExtensionIds.slice(),
    hooksAttached,
    loading,
    loadingExtensions: enabledExtensionIds.length > 0,
    loads
  }
  // The request gate listens only for loaded extensions; requests made while they load must still
  // reach their startup holds (rules, webRequest listeners).
  const releaseRequestGate = state.loadingExtensions ? holdBrowserSessionRequestGate(sess) : null
  void loading
    .catch(() => {})
    .finally(() => {
      releaseRequestGate?.()
      state.loadingExtensions = false
      idleKeptState.dropUnclaimedBrowserExtensionIdleState(profile.id)
    })
  stateByProfileId.set(profile.id, state)
  profileIdByPartition.set(profile.partition, profile.id)
  return sess
}

/** Unloads a profile session's extensions and Orca's wiring; its saved extension data stays. */
async function unloadProfileSession(state: ProfileSessionState): Promise<void> {
  await Promise.all([state.loading.catch(() => {}), state.loads.close()])
  for (const ext of state.session.extensions.getAllExtensions()) {
    removeBrowserExtensionFromSession(state.session, ext.id)
  }
  forgetBrowserExtensionContexts(state.session)
  unregisterBrowserSessionFramePreload(state.session, PRELOAD_ID)
  if (state.hooksAttached) {
    state.hooksAttached = false
    sessionHooks?.detached(state.session)
  }
}

/** Profile delete clears saved extension data before unloading, even if never attached. */
export async function detachBrowserExtensionsFromProfileSession(
  profile: BrowserSessionProfile
): Promise<void> {
  // An idle unload still removing extensions must finish before storage is retired.
  await unloadingByProfileId.get(profile.id)
  const state = stateByProfileId.get(profile.id)
  const sess = state?.session ?? session.fromPartition(profile.partition)
  if (state) {
    stateByProfileId.delete(profile.id)
    profileIdByPartition.delete(profile.partition)
    forgetBrowserExtensionContexts(sess)
    await Promise.all([state.loading.catch(() => {}), state.loads.close()])
  }
  await retireBrowserExtensionProfileStorage(sess, profile.partition).catch((error: unknown) =>
    console.warn('[browser-extensions] Could not clear deleted profile storage:', error)
  )
  try {
    if (state) {
      await unloadProfileSession(state)
    }
  } finally {
    forgetBrowserExtensionLoadFailures({ profileId: profile.id })
    await forgetBrowserExtensionProfileData(profile.id)
  }
}

/** The extensions setting turned off: every profile drops its extensions until it turns on. */
export async function detachBrowserExtensionsFromAllProfileSessions(): Promise<void> {
  const states = [...stateByProfileId.values()]
  const idleUnloads = [...unloadingByProfileId.values()]
  stateByProfileId.clear()
  profileIdByPartition.clear()
  await Promise.all([...states.map(unloadProfileSession), ...idleUnloads])
  forgetBrowserExtensionLoadFailures({})
}

/**
 * A profile with no pages left stops its extensions, as closing a profile's last window does in
 * Chromium; its saved extension data and session state stay. `afterUnload` runs before waiters resume, with whether
 * an attach asked for the profile meanwhile, so it can reattach.
 */
export async function unloadBrowserExtensionsFromIdleProfile(
  profileId: string,
  afterUnload: (reattachRequested: boolean) => void
): Promise<void> {
  const state = stateByProfileId.get(profileId)
  if (!state || unloadingByProfileId.has(profileId)) {
    return
  }
  stateByProfileId.delete(profileId)
  profileIdByPartition.delete(state.profile.partition)
  idleKeptState.beginIdleUnload(profileId, state.session)
  const unloading = unloadProfileSession(state)
    .catch((error: unknown) =>
      console.warn("[browser-extensions] Could not stop an idle profile's extensions:", error)
    )
    .then(() => {
      unloadingByProfileId.delete(profileId)
      try {
        afterUnload(reattachRequestedProfileIds.delete(profileId))
      } catch (error) {
        console.warn("[browser-extensions] Could not restart a profile's extensions:", error)
      }
    })
  unloadingByProfileId.set(profileId, unloading)
  await unloading
}

/** Resolves once an idle unload of this profile, and the reattach it may run, are done. */
export const whenBrowserExtensionProfileUnloaded = (profileId: string): Promise<void> =>
  unloadingByProfileId.get(profileId) ?? Promise.resolve()

/** One profile session's attach-time loads, restore hooks included. */
export function whenBrowserExtensionProfileLoaded(profileId: string): Promise<void> {
  const unloading = unloadingByProfileId.get(profileId)
  return unloading
    ? unloading.then(() => whenBrowserExtensionProfileLoaded(profileId))
    : (stateByProfileId.get(profileId)?.loading.catch(() => {}) ?? Promise.resolve())
}

// The attach or unload its extensions are still loading or unloading for; null when idle.
export const getBrowserExtensionProfileLoadingPhase = (profileId: string): object | null => {
  const state = stateByProfileId.get(profileId)
  return unloadingByProfileId.get(profileId) ?? (state?.loadingExtensions ? state.loading : null)
}

/** Enabled at attach and still loading, unless turned off meanwhile. */
export const isBrowserExtensionStartingInProfile = (
  profileId: string,
  extensionId: string
): boolean => {
  const state = stateByProfileId.get(profileId)
  return Boolean(state?.loadingExtensions && state.loads.isLoading(extensionId))
}

/** The profile already attached in this partition, without scanning every saved profile. */
export const getAttachedBrowserExtensionProfileId = (partition: string): string | null =>
  profileIdByPartition.get(partition) ?? null

export const getBrowserExtensionSessionForProfile = (profileId: string): Electron.Session | null =>
  stateByProfileId.get(profileId)?.session ?? null

/** Every session extensions run in this launch. */
export const listBrowserExtensionSessions = (): Electron.Session[] =>
  [...stateByProfileId.values()].map((state) => state.session)

export const listAttachedBrowserExtensionProfileIds = (): string[] => [...stateByProfileId.keys()]

export const getBrowserExtensionProfile = (profileId: string): BrowserSessionProfile | null =>
  stateByProfileId.get(profileId)?.profile ?? null

export const getBrowserExtensionProfileForPartition = (
  partition: string
): BrowserSessionProfile | null => {
  const profileId = profileIdByPartition.get(partition)
  return profileId ? (stateByProfileId.get(profileId)?.profile ?? null) : null
}

function requireProfileSessionState(profileId: string): ProfileSessionState {
  const state = stateByProfileId.get(profileId)
  if (!state) {
    throw new Error(BROWSER_EXTENSION_PROFILE_UNAVAILABLE)
  }
  return state
}

export async function loadBrowserExtensionIntoProfile(
  profileId: string,
  extension: InstalledBrowserExtension,
  kind: BrowserExtensionLoadKind = 'other'
): Promise<Electron.Extension> {
  const state = requireProfileSessionState(profileId)
  return state.loads.track(extension.id, async (load) => {
    await state.loading
    return loadInstalledBrowserExtensionIntoSession(state.session, profileId, extension, kind, load)
  })
}

/**
 * Developer "Load unpacked": loads Orca's copy of the folder, whose key gives it `extensionId`.
 * `refresh` copies the folder again, so pass it only when no profile can be running the copy.
 */
export async function loadBrowserExtensionFolderIntoProfile(
  profileId: string,
  extensionId: string,
  directory: string,
  options: { refresh: boolean }
): Promise<Electron.Extension> {
  const state = requireProfileSessionState(profileId)
  return state.loads.track(extensionId, async (load) => {
    await state.loading
    const ext = { id: extensionId, source: 'unpacked' as const, path: directory }
    return loadBrowserExtensionIntoSession(state.session, profileId, ext, 'other', load, options)
  })
}

/** Unloads it and cancels its loads in flight, which stop at their next step. */
export const unloadBrowserExtensionFromProfile = (profileId: string, extensionId: string): void => {
  void unloadAndCancel(profileId, extensionId)
}

function unloadAndCancel(profileId: string, extensionId: string): Promise<unknown> {
  clearBrowserExtensionLoadFailure(profileId, extensionId)
  const state = stateByProfileId.get(profileId)
  if (!state) {
    return Promise.resolve()
  }
  const stopped = state.loads.cancel(extensionId)
  if (state.session.extensions.getExtension(extensionId)) {
    removeBrowserExtensionFromSession(state.session, extensionId)
  }
  return stopped
}

/** Resolves once its cancelled loads have stopped, so removal can purge what they wrote. */
export const unloadBrowserExtensionEverywhere = (extensionId: string): Promise<void> =>
  Promise.all([...stateByProfileId.keys()].map((id) => unloadAndCancel(id, extensionId))).then(
    () => undefined
  )
