import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { readBrowserClientHostId } from '@/runtime/browser/client-hosting/browser-client-host-identity'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { observeRemoteOutcome } from './remote-outcome-telemetry'

export const CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS = 45_000
type Pending = { environmentId: string; attempt: number; sawUnavailable: boolean }
type VerdictInput = {
  browserPageId: string
  environmentReachable: boolean
  isActive: boolean
  unavailable: boolean
  loading: boolean
  suppressAttachment: boolean
  hasLoadError: boolean
  placementPending: boolean
  ownedInitialization: boolean
  isPageOpen: () => boolean
  isRestoredFromSession: () => boolean
}

const HYDRATED_KEY = 'orca.clientHostedPageRestart.hydrated'
const pending = new Map<string, Pending>()
const listeners = new Map<string, Set<() => void>>()
let nextAttempt = 0

const notify = (id: string) => void listeners.get(id)?.forEach((fn) => fn())
const take = (id: string) => {
  const entry = pending.get(id)
  return entry ? (pending.delete(id), notify(id), entry) : undefined
}
const arm = (id: string, environmentId: string) => {
  pending.set(id, { environmentId, attempt: ++nextAttempt, sawUnavailable: false })
  notify(id)
}
const isReload = (): boolean => {
  const nav = globalThis.performance?.getEntriesByType?.('navigation')[0] as { type?: string }
  if (nav?.type === 'reload') {
    return true
  }
  try {
    const s = globalThis.window?.sessionStorage
    return s?.getItem(HYDRATED_KEY) === '1' ? true : (s?.setItem(HYDRATED_KEY, '1'), false)
  } catch {
    return false
  }
}
const isPlacedHere = (h: RemoteBrowserPageHandle, ownId: string | null): boolean => {
  if (h.staged || parseRelayedWslHostEnvironmentId(h.environmentId)) {
    return false
  }
  if (!h.placement) {
    return Boolean(h.restoredClientHosted && h.placedHere)
  }
  const hostId = h.placement.kind === 'client' ? h.placement.browserHostClientId : null
  return Boolean(
    hostId &&
    (hostId === ownId || (h.placedHere && (!ownId || hostId === RESTORED_BROWSER_CLIENT_HOST_ID)))
  )
}
const armMatching = (
  handles: Record<string, RemoteBrowserPageHandle>,
  envId?: string,
  ownId = readBrowserClientHostId()
) => {
  for (const [id, h] of Object.entries(handles)) {
    if ((envId === undefined || h.environmentId === envId) && isPlacedHere(h, ownId)) {
      arm(id, h.environmentId)
    }
  }
}

export function armClientHostedPagesForDesktopRestart(
  handles: Record<string, RemoteBrowserPageHandle>,
  session?: Pick<WorkspaceSessionState, 'browserTabsByWorktree' | 'browserPagesByWorkspace'>
): void {
  if (!isMainWindow() || isPairedWebClientWindow() || isReload()) {
    return
  }
  const ownId = readBrowserClientHostId()
  armMatching(handles, undefined, ownId)
  for (const tab of ownId && session
    ? Object.values(session.browserTabsByWorktree ?? {}).flat()
    : []) {
    if (tab.clientHost?.desktopOnly || tab.clientHost?.browserHostClientId !== ownId) {
      continue
    }
    for (const p of session?.browserPagesByWorkspace?.[tab.id] ?? []) {
      const envId = p.browserRuntimeEnvironmentId
      if (envId && !parseRelayedWslHostEnvironmentId(envId) && !pending.has(p.id)) {
        arm(p.id, envId)
      }
    }
  }
}

export const armClientHostedPagesForServerRestart = (
  environmentId: string,
  handles: Record<string, RemoteBrowserPageHandle>
): void => void (!isPairedWebClientWindow() && armMatching(handles, environmentId))

export const clearClientHostedPageRestartsForEnvironments = (ids: readonly string[]): void => {
  const retired = pending.size && ids.length ? new Set(ids) : null
  for (const [id, e] of retired ? pending.entries() : []) {
    if (retired!.has(e.environmentId)) {
      take(id)
    }
  }
}

export const noteClientHostedPageRestartCrash = (pageId: string): void => {
  const e = take(pageId)
  if (e) {
    observeRemoteOutcome(
      e.sawUnavailable
        ? 'client_hosted_page_restart_unavailable'
        : 'client_hosted_page_restart_ended'
    )
  }
}

export const resetClientHostedPageRestartTelemetryForTests = (): void => {
  const ids = [...pending.keys()]
  pending.clear()
  ids.forEach(notify)
  try {
    globalThis.window?.sessionStorage?.removeItem(HYDRATED_KEY)
  } catch {}
}

export function useClientHostedPageRestartVerdict(input: VerdictInput) {
  const { browserPageId: id, environmentReachable: reachable, isActive, unavailable } = input
  const getSnapshot = useCallback(() => pending.get(id)?.attempt ?? null, [id])
  const subscribe = useCallback(
    (fn: () => void) => {
      const set = listeners.get(id) ?? new Set()
      listeners.set(id, set.add(fn))
      return () => void (set.delete(fn) && !set.size && listeners.delete(id))
    },
    [id]
  )
  const attempt = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const loadedRef = useRef(false)
  const stateRef = useRef(input)
  useLayoutEffect(() => {
    stateRef.current = input
    const entry = pending.get(id)
    if (entry && unavailable) {
      entry.sawUnavailable = true
    }
  })
  const settle = useCallback(
    (mode: 'deadline' | 'early') => {
      const entry = take(id)
      if (!entry) {
        return
      }
      const s = stateRef.current
      const unavail =
        s.unavailable ||
        (mode === 'deadline' &&
          s.placementPending &&
          !s.ownedInitialization &&
          s.isRestoredFromSession())
      const loaded =
        loadedRef.current && !unavail && !s.suppressAttachment && !s.loading && !s.hasLoadError
      const key =
        mode === 'deadline'
          ? unavail
            ? 'client_hosted_page_restart_unavailable'
            : loaded
              ? 'client_hosted_page_restart_ok'
              : 'client_hosted_page_restart_not_loaded'
          : loaded
            ? 'client_hosted_page_restart_ok'
            : unavail || entry.sawUnavailable
              ? 'client_hosted_page_restart_unavailable'
              : 'client_hosted_page_restart_ended'
      observeRemoteOutcome(key)
    },
    [id]
  )
  useEffect(() => {
    if (attempt === null || !isActive || !reachable) {
      return
    }
    const timer = setTimeout(() => settle('deadline'), CLIENT_HOSTED_PAGE_RESTART_WINDOW_MS)
    return () => clearTimeout(timer)
  }, [attempt, isActive, reachable, settle])
  useEffect(() => () => void (!stateRef.current.isPageOpen() && settle('early')), [id, settle])
  return {
    noteDocumentLoaded: useCallback((loaded: boolean) => void (loadedRef.current = loaded), []),
    noteReload: useCallback(() => settle('early'), [settle])
  }
}
