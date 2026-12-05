import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectMembershipInput } from '../../../shared/window-ownership/project-membership-roots'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isStage1WindowClaim,
  isTabWindowClaims,
  parseWindowClaim,
  workspaceIdentityOf,
  type Stage1WindowClaim,
  type WindowClaim,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimRefusalCode,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function createNoopWindowOwnershipPorts(): WindowOwnershipPorts {
  return {
    windows: {
      isLive: (windowKey) => windowKey === MAIN_WINDOW_KEY,
      isReady: (windowKey) => windowKey === MAIN_WINDOW_KEY,
      openWindow: () => false,
      waitUntilReady: async () => false,
      destroyWindow: () => {},
      closeWindow: () => {},
      focusWindow: () => false,
      requestRelease: async () => null,
      notifyReleaseAborted: () => {},
      broadcastChanged: () => {},
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => [MAIN_WINDOW_KEY]
    },
    ptys: {
      movePtyToWindow: () => true,
      bindPtyToWindow: () => {},
      clearPtyHolder: () => {}
    },
    layout: {
      publishOwnerChange: () => {}
    },
    persistence: {
      setWindowPayload: () => {},
      clearWindowPayload: () => {}
    },
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => false,
      findWorkspaceRow: () => ({ exists: false, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  }
}

export function mergeWindowOwnershipPorts(
  base: WindowOwnershipPorts,
  overrides: Partial<WindowOwnershipPorts>
): WindowOwnershipPorts {
  return {
    windows: overrides.windows ?? base.windows,
    ptys: overrides.ptys ?? base.ptys,
    layout: overrides.layout ?? base.layout,
    persistence: overrides.persistence ?? base.persistence,
    catalog: overrides.catalog
      ? { isBotHomeTab: base.catalog.isBotHomeTab, ...overrides.catalog }
      : base.catalog
  }
}
export function normalizeMembershipInput(input: ProjectMembershipInput): {
  readonly membershipInput: ProjectMembershipInput
  readonly rows: readonly Worktree[]
} {
  const rows: Worktree[] = []
  for (const row of input.rows) {
    const hostId = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
    rows.push(row.hostId === hostId ? row : { ...row, hostId })
  }
  return { membershipInput: { ...input, rows }, rows }
}

export function initialViewForClaim(
  claim: Stage1WindowClaim,
  diff: WorkspaceOwnerDiff,
  targetWindowKey: string
): WindowOwnershipView {
  if (claim.kind === 'workspace') {
    return {
      activeWorkspace: { hostId: claim.hostId, workspaceKey: claim.workspaceKey },
      activeRepoId: null
    }
  }
  const firstWorkspace = diff.changes.find((c) => c.toWindowKey === targetWindowKey)?.workspace
  if (firstWorkspace) {
    const separator = firstWorkspace.indexOf('|')
    const hostId =
      separator > 0
        ? (normalizeExecutionHostId(firstWorkspace.slice(0, separator)) ?? claim.hostId)
        : claim.hostId
    const workspaceKey = separator !== -1 ? firstWorkspace.slice(separator + 1) : firstWorkspace
    return { activeWorkspace: { hostId, workspaceKey }, activeRepoId: claim.repoId }
  }
  return { activeWorkspace: null, activeRepoId: claim.repoId }
}

export function workspacesInDiff(
  diff: WorkspaceOwnerDiff,
  claim: Stage1WindowClaim
): WorkspaceIdentity[] {
  const set = new Set<WorkspaceIdentity>(diff.changes.map((c) => c.workspace))
  if (claim.kind === 'workspace') {
    set.add(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
  }
  return [...set]
}

export function validateWindowClaimRequest(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  ports: WindowOwnershipPorts,
  item: WindowClaim,
  target: ClaimTarget
): { ok: true; claim: Stage1WindowClaim } | { ok: false; code: ClaimRefusalCode } {
  if (item.kind === 'group') {
    return { ok: false, code: 'group_unsupported' }
  }
  if (item.kind === 'project' && projectGroupIdFromRepoId(item.repoId) !== null) {
    return { ok: false, code: 'folder_project_unsupported' }
  }
  const normalized = parseWindowClaim(item)
  if (!normalized || !isStage1WindowClaim(normalized)) {
    return { ok: false, code: 'item_not_found' }
  }
  const isFloatingClaim = isFloatingTerminalWindowClaim(normalized)
  if (isFloatingClaim && target === 'new-window') {
    // W11: floating terminal can only attach as a secondary claim on a live window, never open as a standalone window.
    return { ok: false, code: 'invalid_target' }
  }
  if (target !== 'new-window') {
    if (
      !target.windowKey ||
      target.windowKey === MAIN_WINDOW_KEY ||
      !ports.windows.isLive(target.windowKey)
    ) {
      return { ok: false, code: 'invalid_target' }
    }
    const existingClaims = claimsByWindow.get(target.windowKey)
    const requestedItemId = claimItemIdentity(normalized)
    // S3: a tab window holds only group claims.
    if (existingClaims && isTabWindowClaims(existingClaims)) {
      return { ok: false, code: 'invalid_target' }
    }
    if (isFloatingClaim) {
      // W11: floating terminal may attach as an extra claim on any live secondary window that owns a primary item.
      if (!existingClaims || existingClaims.length === 0) {
        return { ok: false, code: 'invalid_target' }
      }
    } else if (
      existingClaims &&
      existingClaims.length > 0 &&
      !existingClaims.some((entry) => claimItemIdentity(entry) === requestedItemId)
    ) {
      return { ok: false, code: 'invalid_target' }
    }
  }
  if (normalized.kind === 'project') {
    return ports.catalog.hasProject(normalized.hostId, normalized.repoId)
      ? { ok: true, claim: normalized }
      : { ok: false, code: 'item_not_found' }
  }
  const row = ports.catalog.findWorkspaceRow(normalized.hostId, normalized.workspaceKey)
  if (!row.exists) {
    return { ok: false, code: 'item_not_found' }
  }
  if (row.isArchived) {
    return { ok: false, code: 'workspace_archived' }
  }
  const claimWithInstance: Stage1WindowClaim =
    normalized.instanceId === undefined && row.instanceId !== undefined
      ? { ...normalized, instanceId: row.instanceId }
      : normalized
  return { ok: true, claim: claimWithInstance }
}
