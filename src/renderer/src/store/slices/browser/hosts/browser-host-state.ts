import type { AppState } from '../../../types'
import type {
  BrowserCookieImportResult,
  BrowserPage,
  BrowserSessionProfile
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  getSettingsFocusedExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type {
  BrowserSlice,
  BrowserCookieImportExecutionResult,
  RemoteBrowserPageHandle
} from '../browser-slice-contract'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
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

export function profileListByHostUpdate(
  state: Pick<
    AppState,
    'browserSessionHostIdOverride' | 'browserSessionProfilesByHostId' | 'settings'
  >,
  profiles: BrowserSessionProfile[],
  hostId: ExecutionHostId = getBrowserSettingsHostId(state)
): Partial<BrowserSlice> {
  return {
    ...(getBrowserSettingsHostId(state) === hostId ? { browserSessionProfiles: profiles } : {}),
    browserSessionProfilesByHostId: {
      ...state.browserSessionProfilesByHostId,
      [hostId]: profiles
    }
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

const SYNCED_DEFAULT_PROFILE_HOSTS_KEY = 'orca.browserDefaultProfileSyncedHosts'
let defaultProfileWrites: Promise<void> = Promise.resolve()
let syncedDefaultProfileHosts: Set<ExecutionHostId> | null = null
const defaultProfileEpochByHost = new Map<ExecutionHostId, number>()
const saveSyncedHosts = (hosts: Set<ExecutionHostId>): void => {
  try {
    window.localStorage?.setItem(SYNCED_DEFAULT_PROFILE_HOSTS_KEY, JSON.stringify([...hosts]))
  } catch {}
}
function syncedHosts(): Set<ExecutionHostId> {
  if (syncedDefaultProfileHosts) {
    return syncedDefaultProfileHosts
  }
  syncedDefaultProfileHosts = new Set()
  try {
    const raw = JSON.parse(window.localStorage?.getItem(SYNCED_DEFAULT_PROFILE_HOSTS_KEY) ?? '[]')
    for (const entry of Array.isArray(raw) ? raw : []) {
      const id = typeof entry === 'string' ? parseExecutionHostId(entry)?.id : undefined
      if (id) {
        syncedDefaultProfileHosts.add(id)
      }
    }
  } catch {}
  return syncedDefaultProfileHosts
}
export const hasSyncedDefaultBrowserProfile = (hostId: ExecutionHostId): boolean =>
  syncedHosts().has(hostId)
export const setDefaultBrowserProfileSynced = (hostId: ExecutionHostId, synced: boolean): void => {
  const hosts = syncedHosts()
  if (synced ? !hosts.has(hostId) && Boolean(hosts.add(hostId)) : hosts.delete(hostId)) {
    saveSyncedHosts(hosts)
  }
}
export const getDefaultBrowserProfileEpoch = (hostId: ExecutionHostId): number =>
  defaultProfileEpochByHost.get(hostId) ?? 0
export const bumpDefaultBrowserProfileEpoch = (hostId: ExecutionHostId): number => {
  const next = getDefaultBrowserProfileEpoch(hostId) + 1
  defaultProfileEpochByHost.set(hostId, next)
  return next
}
export const forgetRemovedDefaultBrowserProfileHosts = (removed: ReadonlySet<string>): void => {
  if (removed.size === 0) {
    return
  }
  const hosts = syncedHosts()
  const drop = (map: {
    keys(): Iterable<ExecutionHostId>
    delete(k: ExecutionHostId): boolean
  }) => {
    let changed = false
    for (const hostId of map.keys()) {
      if (isRemovedRuntimeHostId(hostId, removed)) {
        changed = map.delete(hostId) || changed
      }
    }
    return changed
  }
  if (drop(hosts)) {
    saveSyncedHosts(hosts)
  }
  drop(defaultProfileEpochByHost)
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
