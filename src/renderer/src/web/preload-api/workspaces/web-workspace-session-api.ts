import type { PreloadApi } from '../../../../../preload/api-types'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { sanitizeWebRuntimeWorkspaceSession } from './web-workspace-session'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { SESSION_STORAGE_KEY, readJson, writeJson } from '../web-storage'

export function sessionStorageKeyForHost(hostId?: string | null): string {
  const resolved = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  return resolved === LOCAL_EXECUTION_HOST_ID
    ? SESSION_STORAGE_KEY
    : `${SESSION_STORAGE_KEY}.${resolved}`
}

/** Boot from written host partitions, not the repo catalog: folder-only targets have no repo row. */
export function listStoredWorkspaceSessionHostIds(): ExecutionHostId[] {
  const hostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
  const prefix = `${SESSION_STORAGE_KEY}.`
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key?.startsWith(prefix)) {
      continue
    }
    const hostId = normalizeExecutionHostId(key.slice(prefix.length))
    if (hostId) {
      hostIds.add(hostId)
    }
  }
  return [...hostIds]
}

/** Every open Orca page writes the shared copy, so a reload prefers the copy this page wrote. */
function readStoredSession(hostId?: string | null): WorkspaceSessionState {
  const key = sessionStorageKeyForHost(hostId)
  const storage = window.sessionStorage.getItem(key) ? window.sessionStorage : window.localStorage
  return sanitizeWebRuntimeWorkspaceSession(readJson(key, getDefaultWorkspaceSession(), storage))
}

export function storeWorkspaceSession(
  session: WorkspaceSessionState,
  hostId?: string | null
): void {
  const key = sessionStorageKeyForHost(hostId)
  const saved = sanitizeWebRuntimeWorkspaceSession(session)
  try {
    writeJson(key, saved, window.sessionStorage)
  } catch {
    // An older copy left here would win over the shared one after a reload.
    window.sessionStorage.removeItem(key)
  }
  try {
    writeJson(key, saved)
  } catch {
    // Without the open files the rest of the session may still fit.
    writeJson(key, sanitizeWebRuntimeWorkspaceSession({ ...saved, openFilesByWorktree: {} }))
  }
}

export function getStoredWorkspaceSession(hostId?: string | null): WorkspaceSessionState {
  const resolvedHostId = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const localSession = readStoredSession(resolvedHostId)
  if (resolvedHostId !== LOCAL_EXECUTION_HOST_ID || !requireActiveEnvironmentOrNull()) {
    return localSession
  }
  // Why: replaying browser-local terminal handles first creates stale remote PTYs; mirror host session-tabs instead.
  return sanitizeWebRuntimeWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    activeRepoId: localSession.activeRepoId,
    activeWorktreeId: localSession.activeWorktreeId,
    lastVisitedAtByWorktreeId: localSession.lastVisitedAtByWorktreeId
  })
}

export function createWebWorkspaceSessionApi(): Partial<PreloadApi> {
  return {
    session: {
      // Mirrors desktop bridge: non-local hosts persist under a host-suffixed key so their sessions stay isolated from local.
      get: (hostId) => Promise.resolve(getStoredWorkspaceSession(hostId)),
      listHostIds: () => Promise.resolve(listStoredWorkspaceSessionHostIds()),
      set: async (session, hostId) => storeWorkspaceSession(session, hostId),
      patch: async (patch: WorkspaceSessionPatch, hostId) =>
        storeWorkspaceSession({ ...getStoredWorkspaceSession(hostId), ...patch }, hostId),
      // Explicit undefined prevents the web fallback proxy from standing in for desktop-only session IPCs.
      patchEntries: undefined,
      editBrowserHistory: undefined,
      onBrowserHistoryEdited: undefined,
      confirmRehydration: undefined,
      releaseRehydrationBarrier: undefined,
      setPureClientFrozen: undefined,
      onPureClientFrozenChanged: undefined,
      listPureClientFrozen: undefined,
      listUnsavedServerFiles: undefined,
      savePureClientDesktopOverlay: undefined,
      forgetRecoveredTexts: undefined,
      // Why a no-op: web closes reach the host through its session-tab and terminal close RPCs.
      closeTerminalSurface: async () => {},
      // localStorage writes synchronously, so there is no deferred web flush.
      flush: async () => {},
      // No local snapshot store: host-run panes read theirs from the host (host-terminal-scrollback-hydration).
      readTerminalScrollback: async () => null
    }
  }
}
