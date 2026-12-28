import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionHostTabId } from '../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { ownerOfTabInSnapshot } from '../../../../../shared/window-ownership/window-ownership-snapshot-reader'
import {
  MAIN_WINDOW_KEY,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type BotWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from '../../../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

export function ownerWindowKeyOfProject(
  hostId: ExecutionHostId,
  repoId: string,
  snapshot: WindowOwnershipSnapshot
): string {
  for (const entry of snapshot.claims) {
    for (const claim of entry.claims) {
      if (claim.kind === 'project' && claim.hostId === hostId && claim.repoId === repoId) {
        return entry.windowKey
      }
    }
  }
  return MAIN_WINDOW_KEY
}

export function workspaceRefForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WindowWorkspaceRef {
  if (isWorktreeHostIdentity(workspaceKey)) {
    const parsed = parseWorktreeHostIdentity(workspaceKey)
    if (parsed) {
      return {
        hostId:
          getExecutionHostIdFromWorktreeHostIdentity(parsed) ??
          executionHostId ??
          LOCAL_EXECUTION_HOST_ID,
        workspaceKey: getWorktreeIdFromHostIdentity(parsed)
      }
    }
  }
  return {
    hostId: executionHostId ?? LOCAL_EXECUTION_HOST_ID,
    workspaceKey
  }
}

export function workspaceIdentityForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WorkspaceIdentity {
  const ref = workspaceRefForRenderer(workspaceKey, executionHostId)
  return workspaceIdentityOf(ref.hostId, ref.workspaceKey)
}

// A project window can own thousands of workspaces. Check the immutable map once per snapshot.
const hasOwnersBySnapshot = new WeakMap<WindowOwnershipSnapshot, boolean>()

export function hasWorkspaceOwners(snapshot: WindowOwnershipSnapshot): boolean {
  const cached = hasOwnersBySnapshot.get(snapshot)
  if (cached !== undefined) {
    return cached
  }
  const hasOwners = Object.keys(snapshot.ownerByWorkspace).length > 0
  hasOwnersBySnapshot.set(snapshot, hasOwners)
  return hasOwners
}

export function ownerWindowKeyOfWorkspace(
  workspaceKey: string,
  executionHostId: ExecutionHostId | null | undefined,
  snapshot: WindowOwnershipSnapshot
): string {
  const identity = workspaceIdentityForRenderer(workspaceKey, executionHostId)
  return snapshot.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
}

/** Tab-level owner lookup (renderer mirror of main's ownerOfTab). */
export function ownerWindowKeyOfTab(
  workspaceKey: string,
  tabId: string | null | undefined,
  executionHostId: ExecutionHostId | null | undefined,
  snapshot: WindowOwnershipSnapshot
): string {
  return ownerOfTabInSnapshot(
    snapshot,
    workspaceIdentityForRenderer(workspaceKey, executionHostId),
    tabId
  )
}

/** Session-level owner lookup (renderer mirror of main's ownerOfTab for any chat tab id shape,
 *  including reopened `agent-chat-tab-v1-<uuid>` tabs). */
export function ownerWindowKeyOfAgentSession(
  workspaceKey: string,
  sessionId: string,
  executionHostId: ExecutionHostId | null | undefined,
  snapshot: WindowOwnershipSnapshot
): string {
  const entries =
    snapshot.splitByWorkspace?.[workspaceIdentityForRenderer(workspaceKey, executionHostId)]
  if (entries) {
    const canonicalTabId = structuredAgentSessionTabId(sessionId)
    const hostTabId = structuredAgentSessionHostTabId(sessionId)
    const match = entries.find(
      (entry) =>
        entry.agentSessionIds?.includes(sessionId) === true ||
        (entry.agentSessionIds === undefined &&
          (entry.tabIds.includes(canonicalTabId) || entry.tabIds.includes(hostTabId)))
    )
    if (match) {
      return match.windowKey
    }
  }
  return ownerWindowKeyOfWorkspace(workspaceKey, executionHostId, snapshot)
}

export function isValidOwnershipSnapshot(value: unknown): value is WindowOwnershipSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'claims' in value &&
    'ownerByWorkspace' in value &&
    Array.isArray(value.claims) &&
    typeof value.ownerByWorkspace === 'object' &&
    value.ownerByWorkspace !== null
  )
}

export function claimsForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot
): readonly WindowClaim[] {
  if (windowKey === MAIN_WINDOW_KEY) {
    return []
  }
  return snapshot.claims.find((entry) => entry.windowKey === windowKey)?.claims ?? []
}

export function botClaimsForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot
): readonly BotWindowClaim[] {
  return claimsForWindowKey(windowKey, snapshot).filter(
    (claim): claim is BotWindowClaim => claim.kind === 'bot'
  )
}

export function workspaceClaimsForWindowKey(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot
): readonly WorkspaceWindowClaim[] {
  return claimsForWindowKey(windowKey, snapshot).filter(
    (claim): claim is WorkspaceWindowClaim =>
      claim.kind === 'workspace' && isNonFloatingWindowClaim(claim)
  )
}
