// A viewed teammate's workspace is never this window's to save. Its entries route like any
// workspace's, to the view's own host, and that host's partition is dropped before any write.
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewOwner,
  teammateViewHostId
} from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  agentHomeHostId,
  agentHomeOwnerHostId,
  type AgentHomeRow
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  type WorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { SESSION_FOCUS_FIELDS } from '../../../../../shared/workspace-session/workspace-session-host-field-ownership'
import type { TeammateViewReturnTarget } from '@/store/slices/teammate-view/teammate-view-slice'
import type { HostIdByWorktreeId, HostSessionSlices } from './workspace-session-host-split'

export type TeammateViewFocusState = {
  activeWorktreeId?: string | null
  activeTabIdByWorktree?: Readonly<Record<string, string | null | undefined>>
  teammateViewReturnTarget?: TeammateViewReturnTarget | null
  folderWorkspaces?: readonly AgentHomeRow[]
}

/** Routing where a viewed teammate workspace's entries go to the view's own host. */
export function routingTeammateViews(hostIdByWorktreeId: HostIdByWorktreeId): HostIdByWorktreeId {
  return (worktreeId) =>
    isPersonWorkspaceKey(worktreeId)
      ? teammateViewHostId(worktreeId)
      : hostIdByWorktreeId(worktreeId)
}

/** A saved key names no view: a view's stands as its Home until routing saves the return target. */
export function savedWorkspaceKey(
  key: WorkspaceKey | PersonWorkspaceKey | null
): WorkspaceKey | null {
  return key && isPersonWorkspaceKey(key) ? homeOfPersonWorkspace(key) : key
}

function without<T>(
  record: Readonly<Record<string, T>> | undefined,
  drop: (key: string) => boolean
): Readonly<Record<string, T>> | undefined {
  if (!record || !Object.keys(record).some(drop)) {
    return record
  }
  return Object.fromEntries(Object.entries(record).filter(([key]) => !drop(key)))
}

const namesView = (key: string): boolean =>
  isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(key))

/** The globals a view can reach, which stay in this window's partition: focus saves the workspace
 *  Back returns to, and doc visits, close intents and host-qualified visits drop the view's. */
export function withTeammateViewGlobalsRouted<T extends Partial<WorkspaceSessionState>>(
  payload: T,
  state: TeammateViewFocusState,
  worktreeIdByTabId: ReadonlyMap<string, string>
): T {
  const next: Partial<WorkspaceSessionState> = {}
  const view = [state.activeWorktreeId, payload.activeWorktreeId, payload.activeWorkspaceKey].find(
    isPersonWorkspaceKey
  )
  // A tab picked in a view is no tab of this window's either: its own workspace's pick stands.
  const viewTab =
    payload.activeTabId && isPersonWorkspaceKey(worktreeIdByTabId.get(payload.activeTabId))
  if (view || viewTab) {
    const target = state.teammateViewReturnTarget
    const home = view ? homeOfPersonWorkspace(view) : null
    const worktreeId = view ? (target?.worktreeId ?? home) : state.activeWorktreeId
    const homeContext = { rows: selectFolderWorkspaces(state) }
    // Back to the Home itself saves it on its live share's host, as activation would land it.
    const homeHostId = !home
      ? LOCAL_EXECUTION_HOST_ID
      : target?.worktreeId === home
        ? (agentHomeHostId(home, { ...homeContext, current: target.executionHostId }) ??
          target.executionHostId)
        : agentHomeOwnerHostId(home, homeContext)
    const own: Partial<Record<(typeof SESSION_FOCUS_FIELDS)[number], unknown>> = {
      ...(view && {
        activeWorktreeId: worktreeId,
        activeWorkspaceKey: target ? target.workspaceKey : home,
        activeWorkspaceExecutionHostId:
          target && target.worktreeId !== home ? target.executionHostId : homeHostId,
        activeRepoId: target?.activeRepoId ?? null
      }),
      activeTabId: (worktreeId && state.activeTabIdByWorktree?.[worktreeId]) ?? null
    }
    for (const field of SESSION_FOCUS_FIELDS) {
      if (Object.hasOwn(payload, field) && Object.hasOwn(own, field)) {
        Object.assign(next, { [field]: own[field] })
      }
    }
  }
  const docs = payload.workspaceDocHistory
  if (docs?.some((entry) => isPersonWorkspaceKey(entry.docLocation.worktreeId))) {
    next.workspaceDocHistory = docs.filter(
      (entry) => !isPersonWorkspaceKey(entry.docLocation.worktreeId)
    )
  }
  const browserCloses = without(
    payload.clientHostedBrowserCloseIntentsByEnvironment,
    isTeammateViewOwner
  )
  if (browserCloses !== payload.clientHostedBrowserCloseIntentsByEnvironment) {
    next.clientHostedBrowserCloseIntentsByEnvironment = { ...browserCloses }
  }
  const terminalCloses = without(
    payload.pairedTerminalTabCloseIntentsByEnvironment,
    isTeammateViewOwner
  )
  if (terminalCloses !== payload.pairedTerminalTabCloseIntentsByEnvironment) {
    next.pairedTerminalTabCloseIntentsByEnvironment = { ...terminalCloses }
  }
  const visits = without(payload.lastVisitedAtByWorktreeId, namesView)
  if (visits !== payload.lastVisitedAtByWorktreeId) {
    next.lastVisitedAtByWorktreeId = { ...visits }
  }
  return Object.keys(next).length > 0 ? { ...payload, ...next } : payload
}

/** Drops every view host's slice: what routed there is never written. */
export function withoutTeammateViewSlices(slices: HostSessionSlices): HostSessionSlices {
  for (const hostId of Object.keys(slices) as ExecutionHostId[]) {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'runtime' && isTeammateViewOwner(parsed.environmentId)) {
      delete slices[hostId]
    }
  }
  return slices
}
