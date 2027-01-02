import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { admitsClaim } from '#shared/window-ownership/window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isTabWindowClaims,
  parseWindowClaim,
  workspaceIdentityOf,
  type BotWindowClaim,
  type Stage1WindowClaim,
  type WindowClaim,
  type WindowOwnershipView,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import type { WorkspaceOwnerDiff } from '#shared/window-ownership/window-owner-resolution'
import type {
  ClaimRefusalCode,
  ClaimTarget
} from '#shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '#shared/worktree/types'
import type {
  WindowMembershipInput,
  WindowOwnershipCatalogPort,
  WindowOwnershipPorts
} from './window-ownership-ports'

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

export type ClaimableWindowClaim = Stage1WindowClaim | BotWindowClaim

export function initialViewForClaim(
  claim: ClaimableWindowClaim,
  diff: WorkspaceOwnerDiff,
  targetWindowKey: string,
  front: WindowWorkspaceRef | null = null
): WindowOwnershipView {
  if (front) {
    return { activeWorkspace: front, activeRepoId: claim.kind === 'project' ? claim.repoId : null }
  }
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

export function currentOwnerOfClaim(
  state: {
    readonly applied: ReadonlyMap<WorkspaceIdentity, string>
    readonly claimByItem: ReadonlyMap<string, string>
  },
  claim: ClaimableWindowClaim
): string {
  if (claim.kind === 'workspace') {
    return (
      state.applied.get(workspaceIdentityOf(claim.hostId, claim.workspaceKey)) ?? MAIN_WINDOW_KEY
    )
  }
  if (claim.kind === 'bot') {
    return (
      state.applied.get(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)) ??
      MAIN_WINDOW_KEY
    )
  }
  return state.claimByItem.get(claimItemIdentity(claim)) ?? MAIN_WINDOW_KEY
}

type ClaimVerdict =
  | { ok: true; claim: ClaimableWindowClaim }
  | { ok: false; code: ClaimRefusalCode }

export function validateWindowClaimRequest(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  ports: WindowOwnershipPorts,
  item: WindowClaim,
  target: ClaimTarget,
  findWorkspaceRow?: WindowOwnershipCatalogPort['findWorkspaceRow'],
  closingWindows?: ReadonlySet<string>
): ClaimVerdict {
  if (item.kind === 'group') {
    return { ok: false, code: 'group_unsupported' }
  }
  if (item.kind === 'project' && projectGroupIdFromRepoId(item.repoId) !== null) {
    return { ok: false, code: 'folder_project_unsupported' }
  }
  const claim = parseWindowClaim(item)
  if (!claim || claim.kind === 'group') {
    return { ok: false, code: 'item_not_found' }
  }
  if (!targetTakesClaim(claimsByWindow, ports, claim, target, closingWindows)) {
    return { ok: false, code: 'invalid_target' }
  }
  if (claim.kind === 'project') {
    // Main owns no catalog for a paired server, so a miss there is not a removal.
    return ports.catalog.hasProject(claim.hostId, claim.repoId) ||
      parseRoutableExecutionHostId(claim.hostId)?.kind === 'runtime'
      ? { ok: true, claim }
      : { ok: false, code: 'item_not_found' }
  }
  return claim.kind === 'bot'
    ? validateBotClaim(claimsByWindow, ports.catalog, claim, findWorkspaceRow)
    : validateWorkspaceClaim(claimsByWindow, ports.catalog, claim, findWorkspaceRow)
}

function targetTakesClaim(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  ports: WindowOwnershipPorts,
  claim: ClaimableWindowClaim,
  target: ClaimTarget,
  closingWindows: ReadonlySet<string> | undefined
): boolean {
  // The floating terminal joins a live window that already has an item; it never opens one of its own.
  const isFloating = isFloatingTerminalWindowClaim(claim)
  if (target === 'new-window') {
    return !isFloating
  }
  if (
    !target.windowKey ||
    target.windowKey === MAIN_WINDOW_KEY ||
    !ports.windows.isLive(target.windowKey) ||
    closingWindows?.has(target.windowKey)
  ) {
    return false
  }
  const existingClaims = claimsByWindow.get(target.windowKey)
  // A tab window holds only group claims.
  if (existingClaims && isTabWindowClaims(existingClaims)) {
    return false
  }
  if (!existingClaims || existingClaims.length === 0) {
    return !isFloating
  }
  return isFloating || admitsClaim(existingClaims, claim)
}

/** Whether a window holds this workspace, either as a plain workspace or as the Home of a bot. */
function isWorkspaceClaimedAs(
  kind: 'workspace' | 'bot',
  workspace: WorkspaceIdentity,
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>
): boolean {
  for (const claims of claimsByWindow.values()) {
    if (
      claims.some(
        (claim) =>
          claim.kind === kind &&
          workspaceIdentityOf(
            claim.hostId,
            claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
          ) === workspace
      )
    ) {
      return true
    }
  }
  return false
}

function validateBotClaim(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  catalog: WindowOwnershipCatalogPort,
  claim: BotWindowClaim,
  findWorkspaceRow: WindowOwnershipCatalogPort['findWorkspaceRow'] | undefined
): ClaimVerdict {
  const { hostId, homeWorkspaceKey } = claim
  if (
    isWorkspaceClaimedAs('workspace', workspaceIdentityOf(hostId, homeWorkspaceKey), claimsByWindow)
  ) {
    return { ok: false, code: 'invalid_target' }
  }
  if (catalog.hasBot && !catalog.hasBot(hostId, homeWorkspaceKey, claim.botId)) {
    return { ok: false, code: 'item_not_found' }
  }
  const row = findWorkspaceRow
    ? findWorkspaceRow(hostId, homeWorkspaceKey)
    : catalog.findWorkspaceRow(hostId, homeWorkspaceKey)
  if (row.exists && row.isArchived) {
    return { ok: false, code: 'workspace_archived' }
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID && !row.exists) {
    return { ok: false, code: 'item_not_found' }
  }
  return { ok: true, claim }
}

function validateWorkspaceClaim(
  claimsByWindow: ReadonlyMap<string, readonly WindowClaim[]>,
  catalog: WindowOwnershipCatalogPort,
  claim: Extract<Stage1WindowClaim, { kind: 'workspace' }>,
  findWorkspaceRow: WindowOwnershipCatalogPort['findWorkspaceRow'] | undefined
): ClaimVerdict {
  const { hostId, workspaceKey } = claim
  // A bot's Home moves only with its bot.
  if (
    isWorkspaceClaimedAs('bot', workspaceIdentityOf(hostId, workspaceKey), claimsByWindow) ||
    catalog.isBotHome?.(hostId, workspaceKey)
  ) {
    return { ok: false, code: 'invalid_target' }
  }
  const row = findWorkspaceRow
    ? findWorkspaceRow(hostId, workspaceKey)
    : catalog.findWorkspaceRow(hostId, workspaceKey)
  // Main owns no catalog for a paired server, so a missing row there is not a removal (as for bots above).
  if (!row.exists && (row.isFloating || parseRoutableExecutionHostId(hostId)?.kind !== 'runtime')) {
    return { ok: false, code: 'item_not_found' }
  }
  if (row.isArchived) {
    return { ok: false, code: 'workspace_archived' }
  }
  if (row.instanceId === undefined || row.instanceId === claim.instanceId) {
    return { ok: true, claim }
  }
  return claim.instanceId === undefined
    ? { ok: true, claim: { ...claim, instanceId: row.instanceId } }
    : { ok: false, code: 'item_not_found' }
}
