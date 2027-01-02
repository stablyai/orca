import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import type { AppState } from '../../../types'
import type {
  BrowserCookieImportResult,
  BrowserPage,
  BrowserSessionProfile,
  BrowserSessionProfileChange
} from '#shared/browser/workspaces/browser-workspace-types'
import {
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  BrowserSlice,
  BrowserCookieImportExecutionResult,
  RemoteBrowserPageHandle
} from '../browser-slice-contract'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { isRemovedRuntimeHostId } from '../../../host-catalog/removed-runtime-host-rows'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'

/** Seed restored handles only for client-hosted pages, without dead lease placement generations. Server-hosted pages may vanish during runtime restart; leaving their handle absent recreates the saved URL instead of adopting a missing page and deleting the row. First snapshot supplies live placement. */
export function buildRestoredRemoteBrowserPageHandles(
  browserPagesByWorkspace: Record<string, BrowserPage[]>
): Record<string, RemoteBrowserPageHandle> {
  const handles: Record<string, RemoteBrowserPageHandle> = {}
  for (const pages of Object.values(browserPagesByWorkspace)) {
    for (const page of pages) {
      if (
        !page.browserRuntimeEnvironmentId ||
        !page.remoteBrowserPageId ||
        !page.remoteBrowserPageClientHosted
      ) {
        continue
      }
      handles[page.id] = {
        environmentId: page.browserRuntimeEnvironmentId,
        remotePageId: page.remoteBrowserPageId,
        restoredFromSession: true,
        restoredClientHosted: true,
        ...(page.remoteBrowserPagePlacedHere ? { placedHere: true as const } : {})
      }
    }
  }
  return handles
}

/** Staged/restored client-hosted rows must mount local guests before placement confirmation, never streamed panes. */
/** A paired machine hosts its WSL host's pages and streams them here, like a server's own. */
export function isClientHostedBrowserPageHandle(handle: RemoteBrowserPageHandle): boolean {
  return (
    !parseRelayedWslHostEnvironmentId(handle.environmentId) &&
    (handle.placement?.kind === 'client' ||
      (handle.staged === true && handle.stagedClientHosted === true) ||
      handle.restoredClientHosted === true)
  )
}

/** The page's guest is in this desktop's own window, so its webview actions run here. A relayed
 *  WSL host's client-placed page is the paired machine's, reached through the runtime instead. */
export function isBrowserPagePlacedOnThisDesktop(
  handle: Pick<RemoteBrowserPageHandle, 'environmentId' | 'placement'>
): boolean {
  return (
    handle.placement?.kind === 'client' && !parseRelayedWslHostEnvironmentId(handle.environmentId)
  )
}

export function retainCookieImportExecutionHost(
  result: BrowserCookieImportResult,
  executionHostId: ExecutionHostId,
  executionHostLabel: string,
  executionMachine: 'client' | 'remote'
): BrowserCookieImportExecutionResult {
  return {
    ...result,
    executionHostId,
    executionHostLabel,
    executionMachine,
    // An SSH host's import (from Settings) lands in that host's jar, like its page's import.
    executionRemoteEnvironment: (parseExecutionHostId(executionHostId)?.kind ?? 'local') !== 'local'
  }
}

export function getBrowserSettingsHostId(
  state: Pick<AppState, 'browserSessionHostIdOverride' | 'settings'>
): ExecutionHostId {
  return state.browserSessionHostIdOverride ?? getSettingsFocusedExecutionHostId(state.settings)
}

export function getBrowserSettingsRuntimeEnvironmentId(
  state: Pick<AppState, 'browserSessionHostIdOverride' | 'settings'>
): string | null {
  const parsed = parseExecutionHostId(getBrowserSettingsHostId(state))
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

export function getBrowserSessionProfileHostId(
  state: AppState,
  worktreeId: string,
  browserRuntimeEnvironmentId: string | null | undefined
): ExecutionHostId {
  if (browserRuntimeEnvironmentId === null) {
    return LOCAL_EXECUTION_HOST_ID
  }
  if (browserRuntimeEnvironmentId !== undefined) {
    const runtimeEnvironmentId = browserRuntimeEnvironmentId.trim()
    return runtimeEnvironmentId
      ? toRuntimeExecutionHostId(runtimeEnvironmentId)
      : LOCAL_EXECUTION_HOST_ID
  }
  return getExecutionHostIdForWorktree(state, worktreeId)
}

export function isLocalBrowserPageOwner(
  state: AppState,
  worktreeId: string,
  browserRuntimeEnvironmentId: string | null | undefined
): boolean {
  return (
    parseExecutionHostId(
      getBrowserSessionProfileHostId(state, worktreeId, browserRuntimeEnvironmentId)
    )?.kind !== 'runtime'
  )
}

/** True when this desktop hosts the page's live guest (local, SSH, or client-hosted This-device). */
export function isDesktopActiveTrackedBrowserPage(
  state: AppState,
  worktreeId: string,
  browserPageId: string,
  browserRuntimeEnvironmentId: string | null | undefined,
  options?: { surfaced?: boolean; scopeWorktreeId?: string }
): boolean {
  if (isLocalBrowserPageOwner(state, worktreeId, browserRuntimeEnvironmentId)) {
    return true
  }
  // Client-hosted pages have no local per-worktree bridge; only a surfaced active-worktree page is globally active.
  if (
    options?.surfaced === false ||
    (options?.scopeWorktreeId ?? worktreeId) !== state.activeWorktreeId
  ) {
    return false
  }
  const handle = state.remoteBrowserPageHandlesByPageId[browserPageId]
  return Boolean(handle && isClientHostedBrowserPageHandle(handle))
}

export function hasCompleteBrowserProfilesForHost(
  state: Pick<
    AppState,
    'browserSessionProfilesByHostId' | 'browserSessionProfilesCompleteByHostId'
  >,
  hostId: ExecutionHostId
): boolean {
  return (
    state.browserSessionProfilesCompleteByHostId[hostId] === true &&
    Boolean(
      state.browserSessionProfilesByHostId[hostId]?.some((profile) => profile.id === 'default')
    )
  )
}

export function profileListByHostUpdate(
  state: Pick<
    AppState,
    | 'browserSessionHostIdOverride'
    | 'browserSessionProfilesByHostId'
    | 'browserSessionProfilesCompleteByHostId'
    | 'settings'
  >,
  profiles: BrowserSessionProfile[],
  hostId: ExecutionHostId = getBrowserSettingsHostId(state),
  options?: { complete?: boolean }
): Partial<BrowserSlice> {
  const completenessUpdate =
    options?.complete === undefined ||
    Boolean(state.browserSessionProfilesCompleteByHostId[hostId]) === options.complete
      ? {}
      : {
          browserSessionProfilesCompleteByHostId: replaceRecordEntries<true | undefined>(
            state.browserSessionProfilesCompleteByHostId,
            [[hostId, options.complete ? true : null]]
          )
        }
  return {
    ...(getBrowserSettingsHostId(state) === hostId ? { browserSessionProfiles: profiles } : {}),
    browserSessionProfilesByHostId: {
      ...state.browserSessionProfilesByHostId,
      [hostId]: profiles
    },
    ...completenessUpdate
  }
}

export function getBrowserProfilesForHost(
  state: AppState,
  hostId: ExecutionHostId
): BrowserSessionProfile[] {
  return (
    state.browserSessionProfilesByHostId[hostId] ??
    (getBrowserSettingsHostId(state) === hostId ? state.browserSessionProfiles : [])
  )
}

/** The host whose browser profiles a host's pages use: only paired runtimes keep their own; every other host renders on this desktop's. */
export function getBrowserProfileHostId(hostId: ExecutionHostId): ExecutionHostId {
  return parseExecutionHostId(hostId)?.kind === 'runtime' ? hostId : LOCAL_EXECUTION_HOST_ID
}

/** The host's chosen default profile for new tabs, or null for Default. */
export function getDefaultBrowserProfileForHost(
  state: Pick<AppState, 'settings'>,
  hostId: ExecutionHostId
): string | null {
  const profileId =
    state.settings?.browserDefaultProfileIdByHostId?.[getBrowserProfileHostId(hostId)]
  return typeof profileId === 'string' ? profileId : null
}

const SYNCED_HOSTS_KEY = 'orca.browserDefaultProfileSyncedHosts'
let defaultProfileWrites: Promise<void> = Promise.resolve()
let syncedDefaultProfileHosts: Set<ExecutionHostId> | null = null
// A change stops local migration immediately. Reuse awaits the host's current profile.
const defaultProfileChanges = new Map<ExecutionHostId, { verified: boolean }>()
const defaultProfileEpochByHost = new Map<ExecutionHostId, number>()
const saveSyncedHosts = (hosts: Set<ExecutionHostId>): void => {
  try {
    window.localStorage?.setItem(SYNCED_HOSTS_KEY, JSON.stringify([...hosts]))
  } catch {}
}
function syncedHosts(): Set<ExecutionHostId> {
  if (!syncedDefaultProfileHosts) {
    let raw: unknown
    try {
      raw = JSON.parse(window.localStorage?.getItem(SYNCED_HOSTS_KEY) ?? '[]')
    } catch {}
    const parsed = Array.isArray(raw)
      ? raw.map((e) => (typeof e === 'string' ? parseExecutionHostId(e)?.id : undefined))
      : []
    syncedDefaultProfileHosts = new Set(parsed.filter((id): id is ExecutionHostId => Boolean(id)))
  }
  return syncedDefaultProfileHosts
}
export const hasSyncedDefaultBrowserProfile = (id: ExecutionHostId): boolean =>
  syncedHosts().has(id)
export const getDefaultBrowserProfileChange = (
  id: ExecutionHostId
): { readonly verified: boolean } | undefined => defaultProfileChanges.get(id)
export const isDefaultBrowserProfileUnverified = (id: ExecutionHostId): boolean =>
  defaultProfileChanges.get(id)?.verified === false
export const setDefaultBrowserProfileSynced = (
  id: ExecutionHostId,
  synced: boolean | 'pending'
): void => {
  if (synced === 'pending') {
    defaultProfileChanges.set(id, { verified: false })
  } else {
    const change = defaultProfileChanges.get(id)
    if (change) {
      change.verified = true
    }
  }
  const hosts = syncedHosts()
  if (synced ? !hosts.has(id) && Boolean(hosts.add(id)) : hosts.delete(id)) {
    saveSyncedHosts(hosts)
  }
}

export function deletedBrowserProfileId(change?: BrowserSessionProfileChange): string | undefined {
  const id = change?.deletedProfileId
  return typeof id === 'string' && id !== 'default' && id.trim() === id ? id : undefined
}

// Block reuse before the deferred profile actions load, even if their import fails.
export function noteBrowserProfileChange(
  state: Pick<AppState, 'settings' | 'removedRuntimeEnvironmentIds'>,
  hostId: ExecutionHostId,
  change: BrowserSessionProfileChange
): void {
  const deleted = deletedBrowserProfileId(change)
  if (
    !isRemovedRuntimeHostId(hostId, state.removedRuntimeEnvironmentIds) &&
    (change.defaultProfileSet === true ||
      (deleted && deleted === getDefaultBrowserProfileForHost(state, hostId)))
  ) {
    setDefaultBrowserProfileSynced(hostId, 'pending')
  }
}

export const getDefaultBrowserProfileEpoch = (id: ExecutionHostId): number =>
  defaultProfileEpochByHost.get(id) ?? 0
export const bumpDefaultBrowserProfileEpoch = (id: ExecutionHostId): number => {
  const next = getDefaultBrowserProfileEpoch(id) + 1
  defaultProfileEpochByHost.set(id, next)
  return next
}
export const forgetRemovedDefaultBrowserProfileHosts = (removed: ReadonlySet<string>): void => {
  if (removed.size === 0) {
    return
  }
  const hosts = syncedHosts()
  const prev = hosts.size
  hosts.forEach((id) => isRemovedRuntimeHostId(id, removed) && hosts.delete(id))
  if (hosts.size !== prev) {
    saveSyncedHosts(hosts)
  }
  defaultProfileChanges.forEach(
    (_, id) => isRemovedRuntimeHostId(id, removed) && defaultProfileChanges.delete(id)
  )
  defaultProfileEpochByHost.forEach(
    (_, id) => isRemovedRuntimeHostId(id, removed) && defaultProfileEpochByHost.delete(id)
  )
}

/** Rewrites one host's default pick (null = Default) from the latest saved map. */
export function updateDefaultBrowserProfileForHost(
  getState: () => Pick<AppState, 'settings' | 'updateSettings'>,
  hostId: ExecutionHostId,
  next: (current: string | null) => string | null
): Promise<void> {
  // Why: each write replaces the whole map, so it reads the map only after the previous write lands.
  defaultProfileWrites = defaultProfileWrites.then(() => {
    const state = getState()
    if (!state.settings) {
      return
    }
    const { [hostId]: current = null, ...otherHosts } =
      state.settings.browserDefaultProfileIdByHostId ?? {}
    const profileId = next(current)
    if (profileId === current) {
      return
    }
    return state.updateSettings({
      browserDefaultProfileIdByHostId: profileId
        ? { ...otherHosts, [hostId]: profileId }
        : otherHosts
    })
  })
  return defaultProfileWrites
}

export function browserImportStateForHostUpdate(
  state: AppState,
  hostId: ExecutionHostId,
  browserSessionImportState: BrowserSlice['browserSessionImportState']
): Partial<BrowserSlice> {
  return getBrowserSettingsHostId(state) === hostId ? { browserSessionImportState } : state
}

export function getFallbackTabTypeForWorktree(
  worktreeId: string,
  openFiles: AppState['openFiles'],
  terminalTabsByWorktree: AppState['tabsByWorktree'],
  browserTabsByWorktree?: AppState['browserTabsByWorktree']
): AppState['activeTabType'] {
  if (openFiles.some((file) => file.worktreeId === worktreeId)) {
    return 'editor'
  }
  if ((browserTabsByWorktree?.[worktreeId] ?? []).length > 0) {
    return 'browser'
  }
  if ((terminalTabsByWorktree[worktreeId] ?? []).length > 0) {
    return 'terminal'
  }
  return 'terminal'
}
