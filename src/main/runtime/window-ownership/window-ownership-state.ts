import { isDeepStrictEqual } from 'node:util'
import { WorkspaceTransferLocks } from './workspace-transfer-locks'
import { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'
import {
  EMPTY_WORKSPACE_MEMBERSHIP_ROOTS,
  resolveWindowClaimMembershipRoots
} from '../../../shared/window-ownership/project-membership-roots'
import type { RestoredWindowClaimRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  cloneWindowClaim,
  encodeWindowOwnershipPayload,
  hasMembershipClaim,
  isFloatingTerminalWindowClaim,
  persistedKindForWindowClaims,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { sharedParentWindowKeyOfClaims } from '../../../shared/window-ownership/window-claim-batch-mutations'
import { releaseOwnersByWorkspaceOf } from '../../../shared/window-ownership/window-release-owners'
import {
  diffWorkspaceOwners,
  ownerByWorkspaceRecord,
  type WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type { ProjectRootLookup, WindowOwnershipPorts } from './window-ownership-ports'
import { planWindowMembership } from './window-ownership-membership'
import { normalizeMembershipInput } from './window-ownership-validation'
import { splitByWorkspaceOf, type WorkspaceLayoutReader } from './window-group-ownership'

export const EMPTY_VIEW: WindowOwnershipView = {
  activeWorkspace: null,
  activeRepoId: null
}

const sparseRecord = <T extends string>(map?: ReadonlyMap<WorkspaceIdentity, T>) =>
  map?.size ? Object.fromEntries(map) : undefined

export class WindowOwnershipState {
  claimsByWindow = new Map<string, WindowClaim[]>()
  claimByItem = new Map<ClaimItemIdentity, string>()
  claimByWorkspace = new Map<WorkspaceIdentity, ClaimItemIdentity>()
  readonly reservedOwners = new Map<WorkspaceIdentity, string>()
  applied = new Map<WorkspaceIdentity, string>()
  /** Sparse group owners per workspace; empty while no tab window is open. */
  appliedGroups = new Map<WorkspaceIdentity, Map<string, string>>()
  /** Split workspaces that went to another host whose layout does not list them yet. */
  readonly awaitingHostLayout = new Set<WorkspaceIdentity>()
  viewsByWindow = new Map<string, WindowOwnershipView>()
  windowNumberByKey = new Map<string, number>()
  parentWindowKeyByWindow = new Map<string, string>()
  /** Replaced as a whole, never changed in place: snapshots hand it out. */
  nesting: Pick<WindowOwnershipSnapshot, 'releaseOwnerByWorkspace' | 'enclosingClaimByWorkspace'> =
    {}

  readonly workspaceByPty = new Map<string, WorkspaceIdentity>()
  readonly ptysByWorkspace = new Map<WorkspaceIdentity, Set<string>>()
  /** The tab a bound PTY's pane sits in, when the binder knew it. */
  readonly tabByPty = new Map<string, string>()
  /** Where each bound PTY's holder was last put, so a group commit moves only the ones that change. */
  readonly holderByPty = new Map<string, string>()
  readonly closingWindows = new Set<string>()
  readonly restoredRecordsByKey = new Map<string, RestoredWindowClaimRecord>()
  readonly runtimeRehydration = new RuntimeRehydrationBarrier()

  /** Main's layout of a workspace, for resolving tabs of split workspaces; set by the service. */
  readWorkspace: WorkspaceLayoutReader = () => undefined

  onRestoreRowsApplied?: () => void
  frozenForQuit = false
  quiesceTimeoutLogged = false

  private nextWindowNumber = 2
  private hadClaims = false
  private onHasClaimsChanged: ((hasClaims: boolean) => void) | null = null
  private readonly stateChangeListeners = new Set<() => void>()

  constructor(private readonly transferLocks = new WorkspaceTransferLocks()) {}

  onStateChanged(listener: () => void): () => void {
    this.stateChangeListeners.add(listener)
    return () => {
      this.stateChangeListeners.delete(listener)
    }
  }

  notifyStateChanged(): void {
    for (const listener of this.stateChangeListeners) {
      try {
        listener()
      } catch {
        // State listeners (such as app-menu rebuilds) must not disrupt ownership transitions.
      }
    }
  }

  /** Publish committed ownership changes once after all state maps and PTY holders have settled. */
  publishStateChanged(
    ports: WindowOwnershipPorts,
    migratedLocalWorktreeIds?: readonly (readonly [string, string])[]
  ): void {
    this.syncHasClaims()
    const snapshot = this.claimsSnapshot()
    ports.windows.broadcastChanged(
      migratedLocalWorktreeIds?.length ? { ...snapshot, migratedLocalWorktreeIds } : snapshot
    )
    this.notifyStateChanged()
  }

  setOnHasClaimsChanged(listener: ((hasClaims: boolean) => void) | null): void {
    this.onHasClaimsChanged = listener
    if (listener && this.hadClaims) {
      listener(true)
    }
  }

  hasSecondaryClaims(): boolean {
    return this.claimsByWindow.size > 0
  }

  hasNonMainOwners(): boolean {
    return this.applied.size > 0 || this.appliedGroups.size > 0
  }

  private hasClaimKind(match: (claim: WindowClaim) => boolean): boolean {
    for (const claims of this.claimsByWindow.values()) {
      if (claims.some(match)) {
        return true
      }
    }
    return false
  }

  hasBotClaims = (): boolean => this.hasClaimKind((claim) => claim.kind === 'bot')
  hasMembershipClaims = (): boolean =>
    this.hasClaimKind(
      (claim) =>
        claim.kind === 'project' ||
        claim.kind === 'bot' ||
        (claim.kind === 'workspace' && !isFloatingTerminalWindowClaim(claim))
    )

  isTransferring(ws: WorkspaceIdentity): boolean {
    return this.transferLocks.isLocked(ws)
  }

  lockWorkspaces(workspaces: Iterable<WorkspaceIdentity>): void {
    this.transferLocks.lock(workspaces)
  }

  /** Resolves once no transfer holds `ws` (a release queued behind a running move waits for it). */
  whenUnlocked(ws: WorkspaceIdentity): Promise<void> {
    return this.transferLocks.whenUnlocked(ws)
  }

  unlockWorkspaces(workspaces: Iterable<WorkspaceIdentity>): void {
    this.transferLocks.unlock(workspaces)
  }

  syncHasClaims(): void {
    const next = this.claimsByWindow.size > 0
    if (next === this.hadClaims) {
      return
    }
    this.hadClaims = next
    this.onHasClaimsChanged?.(next)
  }

  currentWindowClaims(): WindowClaims[] {
    return [...this.claimsByWindow.entries()].map(([windowKey, claims]) => ({ windowKey, claims }))
  }

  assignWindowNumber(windowKey: string): number {
    const existing = this.windowNumberByKey.get(windowKey)
    if (existing !== undefined) {
      return existing
    }
    const assigned = this.nextWindowNumber++
    this.windowNumberByKey.set(windowKey, assigned)
    return assigned
  }

  replaceClaimsTable(windows: readonly WindowClaims[]): void {
    this.claimsByWindow.clear()
    this.claimByItem.clear()
    for (const entry of windows) {
      if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY || entry.claims.length === 0) {
        continue
      }
      const cloned = entry.claims.map(cloneWindowClaim)
      this.claimsByWindow.set(entry.windowKey, cloned)
      this.assignWindowNumber(entry.windowKey)
      for (const claim of cloned) {
        this.claimByItem.set(claimItemIdentity(claim), entry.windowKey)
      }
    }
    for (const key of this.windowNumberByKey.keys()) {
      if (!this.claimsByWindow.has(key)) {
        this.windowNumberByKey.delete(key)
        this.parentWindowKeyByWindow.delete(key)
      }
    }
  }

  /** Recompute each secondary window's nesting parent window and per-item non-main release owners; returns true if changed. */
  syncParentWindowKeys(roots: ProjectRootLookup): boolean {
    const windows = this.currentWindowClaims()
    const next = new Map<string, string>()
    const nesting = {
      releaseOwnerByWorkspace: sparseRecord(releaseOwnersByWorkspaceOf(windows, roots)),
      enclosingClaimByWorkspace: sparseRecord(roots.enclosingClaimAnchorByIdentity)
    }
    for (const entry of windows) {
      const parent = sharedParentWindowKeyOfClaims(entry.claims, windows, roots, entry.windowKey)
      if (parent) {
        next.set(entry.windowKey, parent)
      }
    }
    const before = [this.nesting, this.parentWindowKeyByWindow]
    const changed = !isDeepStrictEqual([nesting, next], before)
    this.nesting = nesting
    this.parentWindowKeyByWindow = next
    return changed
  }

  claimsSnapshot(): WindowOwnershipSnapshot {
    return {
      claims: this.currentWindowClaims().map((entry) => {
        const parentWindowKey = this.parentWindowKeyByWindow.get(entry.windowKey)
        return {
          windowKey: entry.windowKey,
          claims: entry.claims.map(cloneWindowClaim),
          windowNumber: this.assignWindowNumber(entry.windowKey),
          ...(parentWindowKey !== undefined ? { parentWindowKey } : {})
        }
      }),
      ownerByWorkspace: ownerByWorkspaceRecord(this.applied),
      ...(this.appliedGroups.size > 0
        ? { splitByWorkspace: splitByWorkspaceOf(this, this.readWorkspace) }
        : {}),
      ...this.nesting
    }
  }

  rememberAppliedClaims(
    plan: ReturnType<typeof planWindowMembership>,
    diff?: WorkspaceOwnerDiff
  ): void {
    const next = plan.claimByWorkspace
    for (const ws of plan.resolvedReservations) {
      if (this.applied.get(ws) === plan.desired.get(ws)) {
        this.reservedOwners.delete(ws)
      }
    }
    // A postponed or failed holder move still belongs to its original claim.
    for (const { workspace, fromWindowKey } of diff?.changes ?? []) {
      const previous = this.claimByWorkspace.get(workspace)
      if (previous && this.applied.get(workspace) === fromWindowKey) {
        next.set(workspace, previous)
      }
    }
    this.claimByWorkspace = next
    // A scan can finish before the transfer of its terminal holders commits.
    if (
      this.onRestoreRowsApplied &&
      (!this.hasMembershipClaims() || plan.initialRowsAvailable) &&
      !diff?.changes.some(
        ({ workspace }) => this.applied.get(workspace) !== plan.desired.get(workspace)
      )
    ) {
      const applied = this.onRestoreRowsApplied
      this.onRestoreRowsApplied = undefined
      applied()
    }
  }

  planMutation(ports: WindowOwnershipPorts, windows: readonly WindowClaims[]) {
    const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    const membership = planWindowMembership(windows, membershipInput, this)
    const diff = diffWorkspaceOwners(this.applied, membership.desired)
    return { rows, ...membership, diff }
  }

  computeRootsForClaims(
    ports: WindowOwnershipPorts,
    windows: readonly WindowClaims[]
  ): ProjectRootLookup {
    if (!hasMembershipClaim(windows)) {
      return EMPTY_WORKSPACE_MEMBERSHIP_ROOTS
    }
    const { membershipInput } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    return resolveWindowClaimMembershipRoots(membershipInput, windows)
  }

  persistWindowPayload(
    ports: WindowOwnershipPorts,
    windowKey: string,
    roots?: ProjectRootLookup
  ): void {
    const claims = this.claimsByWindow
      .get(windowKey)
      ?.filter((claim) => !isFloatingTerminalWindowClaim(claim))
    if (!claims || claims.length === 0) {
      return
    }
    const payload: WindowOwnershipPayload = encodeWindowOwnershipPayload({
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims,
      view: this.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
    })
    const windows = this.currentWindowClaims()
    // A tab window restores after the window drawing its workspace; that needs no membership.
    const parentWindowKey =
      claims[0]?.kind === 'group'
        ? this.applied.get(workspaceIdentityOf(claims[0].hostId, claims[0].workspaceKey))
        : sharedParentWindowKeyOfClaims(
            claims,
            windows,
            roots ?? this.computeRootsForClaims(ports, windows),
            windowKey
          )
    const kind = persistedKindForWindowClaims(claims)
    ports.persistence.setWindowPayload(windowKey, payload, { parentWindowKey, kind })
  }

  updateWindowView(
    ports: WindowOwnershipPorts,
    windowKey: string,
    patch: Partial<WindowOwnershipView>
  ): void {
    if (windowKey === MAIN_WINDOW_KEY || !this.claimsByWindow.has(windowKey)) {
      return
    }
    const current = this.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
    const split = patch.split ?? current.split
    const next: WindowOwnershipView = {
      activeWorkspace:
        patch.activeWorkspace !== undefined ? patch.activeWorkspace : current.activeWorkspace,
      activeRepoId: patch.activeRepoId !== undefined ? patch.activeRepoId : current.activeRepoId,
      ...(split ? { split } : {})
    }
    if (
      next.activeWorkspace?.hostId === current.activeWorkspace?.hostId &&
      next.activeWorkspace?.workspaceKey === current.activeWorkspace?.workspaceKey &&
      next.activeRepoId === current.activeRepoId &&
      next.split?.activeGroupId === current.split?.activeGroupId
    ) {
      return
    }
    this.viewsByWindow.set(windowKey, next)
    if (!this.frozenForQuit) {
      this.persistWindowPayload(ports, windowKey)
    }
  }
}
