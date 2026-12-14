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
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { sanitizeWebRuntimeWorkspaceSession } from './web-workspace-session'
import { readLocalWebUIState } from '../preferences/web-ui-state'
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

export function getStoredWorkspaceSession(hostId?: string | null): WorkspaceSessionState {
  const resolvedHostId = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  if (resolvedHostId !== LOCAL_EXECUTION_HOST_ID) {
    return sanitizeWebRuntimeWorkspaceSession(
      readJson(sessionStorageKeyForHost(resolvedHostId), getDefaultWorkspaceSession())
    )
  }
  const localSession = sanitizeWebRuntimeWorkspaceSession(
    readJson(SESSION_STORAGE_KEY, getDefaultWorkspaceSession())
  )
  if (!requireActiveEnvironmentOrNull()) {
    return localSession
  }
  const ui = readLocalWebUIState()
  // Why: replaying browser-local terminal handles first creates stale remote PTYs; mirror host session-tabs instead.
  return sanitizeWebRuntimeWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    activeRepoId: ui.lastActiveRepoId,
    activeWorktreeId: ui.lastActiveWorktreeId,
    lastVisitedAtByWorktreeId: localSession.lastVisitedAtByWorktreeId
  })
}

export function createWebWorkspaceSessionApi(): Partial<PreloadApi> {
  return {
    session: {
      // Mirrors desktop bridge: non-local hosts persist under a host-suffixed key so their sessions stay isolated from local.
      get: (hostId) => Promise.resolve(getStoredWorkspaceSession(hostId)),
      listHostIds: () => Promise.resolve(listStoredWorkspaceSessionHostIds()),
      set: async (session, hostId) => {
        writeJson(sessionStorageKeyForHost(hostId), sanitizeWebRuntimeWorkspaceSession(session))
      },
      patch: async (patch: WorkspaceSessionPatch, hostId) => {
        writeJson(
          sessionStorageKeyForHost(hostId),
          sanitizeWebRuntimeWorkspaceSession({
            ...getStoredWorkspaceSession(hostId),
            ...patch
          })
        )
      },
      patchEntries: async (patch: WorkspaceSessionEntriesPatch, hostId) => {
        const current = sanitizeWebRuntimeWorkspaceSession(
          readJson(sessionStorageKeyForHost(hostId), getDefaultWorkspaceSession())
        )
        const next = applyWorkspaceSessionEntriesPatch(current, patch)
        writeJson(
          sessionStorageKeyForHost(hostId),
          sanitizeWebRuntimeWorkspaceSession({ ...current, ...next })
        )
        return { status: 'applied' as const }
      },
      // Why a no-op: web closes reach the host through its session-tab and terminal close RPCs.
      closeTerminalSurface: async () => {},
      // localStorage writes synchronously, so there is no deferred web flush.
      flush: async () => {},
      // No local snapshot store: host-run panes read theirs from the host (host-terminal-scrollback-hydration).
      readTerminalScrollback: async () => null
    }
  }
}
