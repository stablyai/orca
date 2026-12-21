import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import { admitsClaim } from '../../../shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  hasMembershipClaim,
  isFloatingTerminalWindowClaim,
  isTabWindowClaims,
  parseWindowClaim,
  workspaceIdentityOf,
  type BotWindowClaim,
  type Stage1WindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  desiredOwners,
  type WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClaimRefusalCode,
  ClaimTarget
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../shared/worktree/types'
import type {
  WindowMembershipInput,
  WindowOwnershipCatalogPort,
  WindowOwnershipPorts
} from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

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
      requestRelease: async (_windowKey, req) => ({ transferId: req.transferId, heldInput: {} }),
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
      hasBot: () => false,
      isBotHome: () => false,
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
export function normalizeMembershipInput(input: WindowMembershipInput): {
  readonly membershipInput: WindowMembershipInput
  readonly rows: readonly Worktree[]
} {
  const rows: Worktree[] = []
  for (const row of input.rows) {
    const hostId = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
    rows.push(row.hostId === hostId ? row : { ...row, hostId })
  }
  return { membershipInput: { ...input, rows }, rows }
}

export function planWindowMembership(
  windows: readonly WindowClaims[],
  input: WindowMembershipInput,
  state: Pick<WindowOwnershipState, 'applied' | 'claimByItem'>
) {
  const roots = hasMembershipClaim(windows)
    ? resolveWindowClaimMembershipRoots(input, windows)
    : EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
  const desired = desiredOwners(windows, input.rows, roots)
  if (input.unavailableWorktrees?.size) {
    // An existing project can move to a new window while its worktrees are unavailable.
    const targetByPreviousWindow = new Map<string, string>()
    for (const { windowKey, claims } of windows) {
      const project = claims.find((claim) => claim.kind === 'project')
      const previous = project && state.claimByItem.get(claimItemIdentity(project))
      if (previous) {
        targetByPreviousWindow.set(previous, windowKey)
      }
    }
    for (const identity of input.unavailableWorktrees) {
      const previous = state.applied.get(identity)
      const target = previous && targetByPreviousWindow.get(previous)
      if (target && !desired.has(identity)) {
        desired.set(identity, target)
      }
    }
  }
  return { roots, desired }
}

export type ClaimableWindowClaim = Stage1WindowClaim | BotWindowClaim

export function initialViewForClaim(
  claim: ClaimableWindowClaim,
  diff: WorkspaceOwnerDiff,
  targetWindowKey: string
): WindowOwnershipView {
  if (claim.kind === 'workspace') {
    return {
      activeWorkspace: { hostId: claim.hostId, workspaceKey: claim.workspaceKey },
      activeRepoId: null
    }
  }
  if (claim.kind === 'bot') {
    return {
      activeWorkspace: { hostId: claim.hostId, workspaceKey: claim.homeWorkspaceKey },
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
  claim: ClaimableWindowClaim
): WorkspaceIdentity[] {
  const set = new Set<WorkspaceIdentity>(diff.changes.map((c) => c.workspace))
  if (claim.kind === 'workspace') {
    set.add(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
  } else if (claim.kind === 'bot') {
    set.add(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
  }
  return [...set]
}

export function validateWindowClaimRequest(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  ports: WindowOwnershipPorts,
  item: WindowClaim,
  target: ClaimTarget,
  findWorkspaceRow?: WindowOwnershipCatalogPort['findWorkspaceRow']
): { ok: true; claim: ClaimableWindowClaim } | { ok: false; code: ClaimRefusalCode } {
  if (item.kind === 'group') {
    return { ok: false, code: 'group_unsupported' }
  }
  if (item.kind === 'project' && projectGroupIdFromRepoId(item.repoId) !== null) {
    return { ok: false, code: 'folder_project_unsupported' }
  }
  const normalized = parseWindowClaim(item)
  if (!normalized || normalized.kind === 'group') {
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
      !admitsClaim(existingClaims, normalized)
    ) {
      return { ok: false, code: 'invalid_target' }
    }
  }
  if (normalized.kind === 'project') {
    return ports.catalog.hasProject(normalized.hostId, normalized.repoId)
      ? { ok: true, claim: normalized }
      : { ok: false, code: 'item_not_found' }
  }
  if (normalized.kind === 'bot') {
    const homeId = workspaceIdentityOf(normalized.hostId, normalized.homeWorkspaceKey)
    for (const claims of claimsByWindow.values()) {
      if (
        claims.some(
          (claim) =>
            claim.kind === 'workspace' &&
            workspaceIdentityOf(claim.hostId, claim.workspaceKey) === homeId
        )
      ) {
        return { ok: false, code: 'invalid_target' }
      }
    }
    if (
      ports.catalog.hasBot &&
      !ports.catalog.hasBot(normalized.hostId, normalized.homeWorkspaceKey, normalized.botId)
    ) {
      return { ok: false, code: 'item_not_found' }
    }
    const row = findWorkspaceRow
      ? findWorkspaceRow(normalized.hostId, normalized.homeWorkspaceKey)
      : ports.catalog.findWorkspaceRow(normalized.hostId, normalized.homeWorkspaceKey)
    if (row.exists && row.isArchived) {
      return { ok: false, code: 'workspace_archived' }
    }
    if (normalized.hostId === LOCAL_EXECUTION_HOST_ID && !row.exists) {
      return { ok: false, code: 'item_not_found' }
    }
    return { ok: true, claim: normalized }
  }
  const wsId = workspaceIdentityOf(normalized.hostId, normalized.workspaceKey)
  for (const claims of claimsByWindow.values()) {
    if (
      claims.some(
        (claim) =>
          claim.kind === 'bot' && workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey) === wsId
      )
    ) {
      return { ok: false, code: 'invalid_target' }
    }
  }
  if (ports.catalog.isBotHome?.(normalized.hostId, normalized.workspaceKey)) {
    return { ok: false, code: 'invalid_target' }
  }
  const row = findWorkspaceRow
    ? findWorkspaceRow(normalized.hostId, normalized.workspaceKey)
    : ports.catalog.findWorkspaceRow(normalized.hostId, normalized.workspaceKey)
  // Main owns no catalog for a paired server, so a missing row there is not a removal (as for bots above).
  if (
    !row.exists &&
    (row.isFloating || parseRoutableExecutionHostId(normalized.hostId)?.kind !== 'runtime')
  ) {
    return { ok: false, code: 'item_not_found' }
  }
  if (row.isArchived) {
    return { ok: false, code: 'workspace_archived' }
  }
  const claimWithInstance: ClaimableWindowClaim =
    normalized.instanceId === undefined && row.instanceId !== undefined
      ? { ...normalized, instanceId: row.instanceId }
      : normalized
  return { ok: true, claim: claimWithInstance }
}
