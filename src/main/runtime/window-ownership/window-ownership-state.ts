import { resolveProjectMembershipRoots } from '../../../shared/window-ownership/project-membership-roots'
import type { RestoredWindowClaimRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  cloneWindowClaim,
  encodeWindowOwnershipPayload,
  hasProjectClaim,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  EMPTY_PROJECT_MEMBERSHIP_ROOTS,
  desiredOwners,
  diffWorkspaceOwners,
  ownerByWorkspaceRecord,
  parentWindowKeyOfClaim,
  type OwnershipWorkspaceRow,
  type WorkspaceOwnerDiff
} from '../../../shared/window-ownership/window-owner-resolution'
import type {
  ClosedWindowRecord,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { ProjectRootLookup, WindowOwnershipPorts } from './window-ownership-ports'
import { normalizeMembershipInput } from './window-ownership-validation'

export const EMPTY_VIEW: WindowOwnershipView = {
  activeWorkspace: null,
  activeRepoId: null
}

export class WindowOwnershipState {
  claimsByWindow = new Map<string, WindowClaim[]>()
  claimByItem = new Map<ClaimItemIdentity, string>()
  applied = new Map<WorkspaceIdentity, string>()
  viewsByWindow = new Map<string, WindowOwnershipView>()

  readonly workspaceByPty = new Map<string, WorkspaceIdentity>()
  readonly ptysByWorkspace = new Map<WorkspaceIdentity, Set<string>>()
  readonly transferLockCounts = new Map<WorkspaceIdentity, number>()
  readonly closingWindows = new Set<string>()
  readonly restoredRecordsByKey = new Map<string, RestoredWindowClaimRecord>()

  lastClosedWindow: ClosedWindowRecord | null = null
  frozenForQuit = false
  quiesceTimeoutLogged = false

  private hadClaims = false
  private onHasClaimsChanged: ((hasClaims: boolean) => void) | null = null
  private readonly stateChangeListeners = new Set<() => void>()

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

  setOnHasClaimsChanged(listener: ((hasClaims: boolean) => void) | null): void {
    this.onHasClaimsChanged = listener
    if (listener && this.hadClaims) {
      listener(true)
    }
  }

  hasSecondaryClaims(): boolean {
    return this.claimsByWindow.size > 0
  }

  isTransferring(ws: WorkspaceIdentity): boolean {
    return (this.transferLockCounts.get(ws) ?? 0) > 0
  }

  lockWorkspaces(workspaces: Iterable<WorkspaceIdentity>): void {
    for (const ws of workspaces) {
      this.transferLockCounts.set(ws, (this.transferLockCounts.get(ws) ?? 0) + 1)
    }
  }

  unlockWorkspaces(workspaces: Iterable<WorkspaceIdentity>): void {
    for (const ws of workspaces) {
      const next = (this.transferLockCounts.get(ws) ?? 0) - 1
      if (next <= 0) {
        this.transferLockCounts.delete(ws)
      } else {
        this.transferLockCounts.set(ws, next)
      }
    }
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
    const list: WindowClaims[] = []
    for (const [windowKey, claims] of this.claimsByWindow) {
      list.push({ windowKey, claims })
    }
    return list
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
      for (const claim of cloned) {
        this.claimByItem.set(claimItemIdentity(claim), entry.windowKey)
      }
    }
    this.syncHasClaims()
    this.notifyStateChanged()
  }

  claimsSnapshot(): WindowOwnershipSnapshot {
    return {
      claims: this.currentWindowClaims().map((entry) => ({
        windowKey: entry.windowKey,
        claims: entry.claims.map(cloneWindowClaim)
      })),
      ownerByWorkspace: ownerByWorkspaceRecord(this.applied)
    }
  }

  planMutation(
    ports: WindowOwnershipPorts,
    windows: readonly WindowClaims[]
  ): {
    readonly rows: readonly OwnershipWorkspaceRow[]
    readonly roots: ProjectRootLookup
    readonly desired: Map<WorkspaceIdentity, string>
    readonly diff: WorkspaceOwnerDiff
  } {
    const { membershipInput, rows } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    const roots = hasProjectClaim(windows)
      ? resolveProjectMembershipRoots(membershipInput)
      : EMPTY_PROJECT_MEMBERSHIP_ROOTS
    const desired = desiredOwners(windows, rows, roots)
    const diff = diffWorkspaceOwners(this.applied, desired)
    return { rows, roots, desired, diff }
  }

  computeRootsForClaims(
    ports: WindowOwnershipPorts,
    windows: readonly WindowClaims[]
  ): ProjectRootLookup {
    if (!hasProjectClaim(windows)) {
      return EMPTY_PROJECT_MEMBERSHIP_ROOTS
    }
    const { membershipInput } = normalizeMembershipInput(ports.catalog.getMembershipInput())
    return resolveProjectMembershipRoots(membershipInput)
  }

  persistWindowPayload(
    ports: WindowOwnershipPorts,
    windowKey: string,
    roots: ProjectRootLookup
  ): void {
    const claims = this.claimsByWindow.get(windowKey)
    if (!claims || claims.length === 0) {
      return
    }
    const payload: WindowOwnershipPayload = encodeWindowOwnershipPayload({
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims,
      view: this.viewsByWindow.get(windowKey) ?? EMPTY_VIEW
    })
    const parentWindowKey = parentWindowKeyOfClaim(
      claims[0],
      this.currentWindowClaims(),
      roots,
      windowKey
    )
    ports.persistence.setWindowPayload(windowKey, payload, { parentWindowKey })
  }

  rememberClosedWindow(claims: readonly WindowClaim[], bounds: WindowBoundsRect | null): void {
    const primary = claims[0]
    if (!primary || (primary.kind !== 'project' && primary.kind !== 'workspace')) {
      return
    }
    this.lastClosedWindow = {
      kind: primary.kind,
      claims: claims.map(cloneWindowClaim),
      bounds
    }
    this.notifyStateChanged()
  }

  takeLastClosedWindow(): ClosedWindowRecord | null {
    const record = this.lastClosedWindow
    this.lastClosedWindow = null
    if (record) {
      this.notifyStateChanged()
    }
    return record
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
    const next: WindowOwnershipView = {
      activeWorkspace:
        patch.activeWorkspace !== undefined ? patch.activeWorkspace : current.activeWorkspace,
      activeRepoId: patch.activeRepoId !== undefined ? patch.activeRepoId : current.activeRepoId
    }
    if (
      next.activeWorkspace?.hostId === current.activeWorkspace?.hostId &&
      next.activeWorkspace?.workspaceKey === current.activeWorkspace?.workspaceKey &&
      next.activeRepoId === current.activeRepoId
    ) {
      return
    }
    this.viewsByWindow.set(windowKey, next)
    this.notifyStateChanged()
    if (!this.frozenForQuit) {
      this.persistWindowPayload(
        ports,
        windowKey,
        this.computeRootsForClaims(ports, this.currentWindowClaims())
      )
    }
  }

  bindPty(ports: WindowOwnershipPorts, ptyId: string, ws: WorkspaceIdentity): void {
    if (!ptyId) {
      return
    }
    const previous = this.workspaceByPty.get(ptyId)
    if (previous && previous !== ws) {
      const prevSet = this.ptysByWorkspace.get(previous)
      prevSet?.delete(ptyId)
      if (prevSet && prevSet.size === 0) {
        this.ptysByWorkspace.delete(previous)
      }
    }
    this.workspaceByPty.set(ptyId, ws)
    let set = this.ptysByWorkspace.get(ws)
    if (!set) {
      set = new Set()
      this.ptysByWorkspace.set(ws, set)
    }
    set.add(ptyId)
    ports.ptys.bindPtyToWindow(ptyId, this.applied.get(ws) ?? MAIN_WINDOW_KEY)
  }

  unbindPty(ports: WindowOwnershipPorts, ptyId: string): void {
    const ws = this.workspaceByPty.get(ptyId)
    if (ws !== undefined) {
      this.workspaceByPty.delete(ptyId)
      const set = this.ptysByWorkspace.get(ws)
      set?.delete(ptyId)
      if (set && set.size === 0) {
        this.ptysByWorkspace.delete(ws)
      }
    }
    ports.ptys.clearPtyHolder(ptyId)
  }

  syncWindowPtyHolders(ports: WindowOwnershipPorts, windowKey: string): void {
    for (const [ws, ptyIds] of this.ptysByWorkspace) {
      if ((this.applied.get(ws) ?? MAIN_WINDOW_KEY) !== windowKey) {
        continue
      }
      for (const ptyId of ptyIds) {
        ports.ptys.bindPtyToWindow(ptyId, windowKey)
      }
    }
  }

  listOrphanedClaimedWindows(ports: WindowOwnershipPorts): string[] {
    const registered = new Set(ports.windows.listRegisteredWindowKeys())
    const orphaned: string[] = []
    for (const windowKey of this.claimsByWindow.keys()) {
      if (!registered.has(windowKey) && !ports.windows.isLive(windowKey)) {
        orphaned.push(windowKey)
      }
    }
    return orphaned
  }
}
