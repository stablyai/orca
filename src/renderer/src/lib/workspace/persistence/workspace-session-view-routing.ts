// A viewed teammate's workspace is never this window's to save. Its entries route like any
// workspace's, to the view's own host, and that host's partition is dropped before any write.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  type PersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner,
  teammateViewHostId
} from '#shared/workspace/identity/teammate-view-owner-name'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  agentHomeHostId,
  agentHomeOwnerHostId,
  type AgentHomeRow
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { SESSION_FOCUS_FIELDS } from '#shared/workspace-session/workspace-session-host-field-ownership'
import {
  collectTeammateViewTabIds,
  isTeammateViewVisitKey,
  stripTeammateViewSessionTabs
} from '#shared/workspace-session/strip-teammate-view-session-entries'
import type { TeammateViewReturnTarget } from '@/store/slices/teammate-view/teammate-view-slice'
import type { HostIdByWorktreeId, HostSessionSlices } from './workspace-session-host-split'

export type TeammateViewFocusState = {
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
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

type SavedFocus = Partial<Record<(typeof SESSION_FOCUS_FIELDS)[number], unknown>>

function savedHomeHostId(
  home: string | null,
  target: TeammateViewReturnTarget | null,
  state: TeammateViewFocusState
): ExecutionHostId | null {
  if (!home) {
    return null
  }
  const rows = selectFolderWorkspaces(state)
  // Back to the Home itself saves it on its live share's host, as activation would land it.
  return target?.worktreeId === home
    ? (agentHomeHostId(home, { rows, current: target.executionHostId }) ?? target.executionHostId)
    : agentHomeOwnerHostId(home, { rows })
}

/** The workspace that is saved while a view is open: the one Back returns to, else the viewed agent's Home. */
function workspaceBackLeadsTo(view: PersonWorkspaceKey | undefined, state: TeammateViewFocusState) {
  const returnTarget = state.teammateViewReturnTarget
  const target =
    returnTarget && !isTeammateViewHostId(returnTarget.executionHostId) ? returnTarget : null
  const home = view ? homeOfPersonWorkspace(view) : null
  const homeHostId = savedHomeHostId(home, target, state)
  return {
    activeWorktreeId: target?.worktreeId ?? home,
    activeWorkspaceKey: target ? target.workspaceKey : home,
    activeWorkspaceExecutionHostId:
      target && target.worktreeId !== home ? target.executionHostId : homeHostId,
    activeRepoId: target?.activeRepoId ?? null
  }
}

/** The focus to save in place of a teammate's workspace or tab, or null when neither is focused. */
function focusSavedForTeammateView(
  payload: Partial<WorkspaceSessionState>,
  state: TeammateViewFocusState,
  worktreeIdByTabId: ReadonlyMap<string, string>,
  leakedTabIds: ReadonlySet<string>
): SavedFocus | null {
  const view = [state.activeWorktreeId, payload.activeWorktreeId, payload.activeWorkspaceKey].find(
    isPersonWorkspaceKey
  )
  const isViewFocused =
    view !== undefined ||
    isTeammateViewHostId(payload.activeWorkspaceExecutionHostId) ||
    isTeammateViewHostId(state.activeWorkspaceExecutionHostId)
  // A tab picked in a view (or backed by a teammate-view PTY) is no tab of this window's either.
  const isViewTab =
    payload.activeTabId &&
    (isPersonWorkspaceKey(worktreeIdByTabId.get(payload.activeTabId)) ||
      leakedTabIds.has(payload.activeTabId))
  if (!isViewFocused && !isViewTab) {
    return null
  }
  const workspace = isViewFocused ? workspaceBackLeadsTo(view, state) : null
  const worktreeId = workspace ? workspace.activeWorktreeId : state.activeWorktreeId
  const tabId = worktreeId ? state.activeTabIdByWorktree?.[worktreeId] : null
  return { ...workspace, activeTabId: tabId && !leakedTabIds.has(tabId) ? tabId : null }
}

/** The globals a view can reach, which stay in this window's partition: focus saves the workspace
 *  Back returns to, and doc visits, close intents, leaked view tabs and host-qualified visits drop the view's. */
export function withTeammateViewGlobalsRouted<T extends Partial<WorkspaceSessionState>>(
  payload: T,
  state: TeammateViewFocusState,
  worktreeIdByTabId: ReadonlyMap<string, string>
): T {
  const leakedTabIds = collectTeammateViewTabIds(payload)
  const base = stripTeammateViewSessionTabs(payload, leakedTabIds)
  const next: Partial<WorkspaceSessionState> = {}
  const focus = focusSavedForTeammateView(payload, state, worktreeIdByTabId, leakedTabIds)
  for (const field of SESSION_FOCUS_FIELDS) {
    if (focus && Object.hasOwn(base, field) && Object.hasOwn(focus, field)) {
      Object.assign(next, { [field]: focus[field] })
    }
  }
  const docs = base.workspaceDocHistory
  if (docs?.some((entry) => isPersonWorkspaceKey(entry.docLocation.worktreeId))) {
    next.workspaceDocHistory = docs.filter(
      (entry) => !isPersonWorkspaceKey(entry.docLocation.worktreeId)
    )
  }
  const browserCloses = without(
    base.clientHostedBrowserCloseIntentsByEnvironment,
    isTeammateViewOwner
  )
  if (browserCloses !== base.clientHostedBrowserCloseIntentsByEnvironment) {
    next.clientHostedBrowserCloseIntentsByEnvironment = { ...browserCloses }
  }
  const terminalCloses = without(
    base.pairedTerminalTabCloseIntentsByEnvironment,
    isTeammateViewOwner
  )
  if (terminalCloses !== base.pairedTerminalTabCloseIntentsByEnvironment) {
    next.pairedTerminalTabCloseIntentsByEnvironment = { ...terminalCloses }
  }
  const visits = without(base.lastVisitedAtByWorktreeId, isTeammateViewVisitKey)
  if (visits !== base.lastVisitedAtByWorktreeId) {
    next.lastVisitedAtByWorktreeId = { ...visits }
  }
  return Object.keys(next).length > 0 ? { ...base, ...next } : base
}

/** Drops every view host's slice: what routed there is never written. */
export function withoutTeammateViewSlices(slices: HostSessionSlices): HostSessionSlices {
  for (const hostId of Object.keys(slices) as ExecutionHostId[]) {
    if (isTeammateViewHostId(hostId)) {
      delete slices[hostId]
    }
  }
  return slices
}
