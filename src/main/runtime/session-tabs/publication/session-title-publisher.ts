import { OrcaRuntimeWithStopTerminalsForProject } from '../../terminal/stop/project-terminal-stop'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowOwns } from '../person/person-workspace-target'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { isMainLayoutCacheOracleEnabled } from '../../terminal/surface/layout-cache-oracle-gate'
import { verifyTitleSurfacesCache } from '../../terminal/surface/terminal-surface-oracle'
import { verifyScopedSessionTitleAuthority } from '../../terminal/surface/graph-sync-cache-oracle'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'

export type SessionTitlePublisher = {
  windowId: number
  rendererGeneration: string
  surfaceIds: ReadonlySet<string>
}

export type SessionTitleAuthority = ReadonlyMap<string, ReadonlySet<string>>

/** Main's held rows → the terminals in them that resolve session titles; rows are replaced, never edited. */
const titleSurfacesOfRows = new WeakMap<object, ReadonlySet<string>>()

function titleSurfacesOf(rows: {
  tabs: readonly { type: string; id: string; resolvesSessionTitle?: boolean }[]
}): ReadonlySet<string> {
  let ids = titleSurfacesOfRows.get(rows)
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    ids &&
    rows.tabs.length <= 256 &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyTitleSurfacesCache(ids, rows)
  }
  if (!ids) {
    ids = new Set(
      rows.tabs.flatMap((tab) =>
        tab.type === 'terminal' && tab.resolvesSessionTitle ? [tab.id] : []
      )
    )
    titleSurfacesOfRows.set(rows, ids)
  }
  return ids
}

export type ScopedSessionTitleAuthority = {
  record: (worktreeId: string) => void
  /** Record worktrees whose main-owned status flipped, reading prior authority under the old owner. */
  recordOwnershipChange: (
    previousOwned: ReadonlySet<string>,
    nextOwned: ReadonlySet<string>
  ) => void
  republish: (alreadyChanged?: ReadonlySet<string>) => void
}

function surfaceIdsDiffer(
  previous: ReadonlySet<string> | undefined,
  next: ReadonlySet<string> | undefined
): boolean {
  if (previous === next) {
    return false
  }
  const prevSize = previous?.size ?? 0
  const nextSize = next?.size ?? 0
  if (prevSize !== nextSize) {
    return true
  }
  if (prevSize === 0 || !previous) {
    return false
  }
  for (const id of previous) {
    if (!next?.has(id)) {
      return true
    }
  }
  return false
}

export abstract class OrcaRuntimeWithSessionTitleAuthority extends OrcaRuntimeWithStopTerminalsForProject {
  private currentSessionTitlePublisher(
    worktreeId: string,
    mainWrites = this.mainWritesSessionRows(worktreeId)
  ): SessionTitlePublisher | undefined {
    const publisher = mainWrites
      ? this.mainRowsTitlePublisher(worktreeId)
      : this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)?.titlePublisher
    const matchesAuthoritative =
      publisher &&
      publisher.windowId === this.authoritativeWindowId &&
      publisher.rendererGeneration === this.rendererGeneration
    const matchesSecondary =
      publisher &&
      this.windowPublishers.isCurrentPublisher(publisher.windowId, publisher.rendererGeneration)
    return (
      (publisher &&
        this.graphStatus === 'ready' &&
        publisher.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        (matchesAuthoritative || matchesSecondary) &&
        publisher) ||
      undefined
    )
  }

  /** Main's rows follow the window's report: the window resolves the session names its rows say. */
  private mainRowsTitlePublisher(worktreeId: string): SessionTitlePublisher | undefined {
    const rows = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (this.authoritativeWindowId === null || this.rendererGeneration === null || !rows) {
      return undefined
    }
    return {
      windowId: this.authoritativeWindowId,
      rendererGeneration: this.rendererGeneration,
      surfaceIds: titleSurfacesOf(rows)
    }
  }

  protected isSessionTitlePublisher(worktreeId: string, surfaceId: string): boolean {
    return !!(
      windowOwns(worktreeId) &&
      this.hasAuthoritativeWindow() &&
      this.currentSessionTitlePublisher(worktreeId)?.surfaceIds.has(surfaceId)
    )
  }

  protected captureSessionTitleAuthority(): SessionTitleAuthority {
    const authority = new Map<string, ReadonlySet<string>>()
    if (
      this.graphStatus !== 'ready' ||
      this.authoritativeWindowId === null ||
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
    ) {
      return authority
    }
    const mainWrites = this.captureMainOwnership()
    const worktreeIds = new Set(this.acceptedRendererMobileSnapshotByWorktree.keys())
    for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
      if (mainWrites(worktreeId)) {
        worktreeIds.add(worktreeId)
      }
    }
    for (const worktreeId of worktreeIds) {
      // The close callback can run after the OS window is gone; ready still names its last publication.
      const ids = this.currentSessionTitlePublisher(worktreeId, mainWrites(worktreeId))?.surfaceIds
      if (ids?.size) {
        authority.set(worktreeId, ids)
      }
    }
    return authority
  }

  /** Track only mutated worktrees when authority globals stay fixed; null falls back to full capture. */
  protected beginScopedSessionTitleAuthority(
    windowId: number,
    rendererGeneration: string | null | undefined
  ): ScopedSessionTitleAuthority | null {
    if (
      this.graphStatus !== 'ready' ||
      this.authoritativeWindowId === null ||
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID ||
      windowId !== this.authoritativeWindowId ||
      (rendererGeneration !== undefined && rendererGeneration !== this.rendererGeneration) ||
      (ORCA_LAYOUT_OWNER_IS_MAIN && !startedMainTerminalSurfaces(this))
    ) {
      return null
    }
    const oracleBefore =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled() &&
      this.mobileSessionTabsByWorktree.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
        ? this.captureSessionTitleAuthority()
        : null
    const before = new Map<string, ReadonlySet<string> | undefined>()
    return {
      record: (worktreeId) => {
        if (!before.has(worktreeId)) {
          before.set(worktreeId, this.currentSessionTitlePublisher(worktreeId)?.surfaceIds)
        }
      },
      recordOwnershipChange: (previousOwned, nextOwned) => {
        if (previousOwned === nextOwned) {
          return
        }
        for (const worktreeId of previousOwned) {
          if (!nextOwned.has(worktreeId) && !before.has(worktreeId)) {
            before.set(worktreeId, this.currentSessionTitlePublisher(worktreeId, true)?.surfaceIds)
          }
        }
        for (const worktreeId of nextOwned) {
          if (!previousOwned.has(worktreeId) && !before.has(worktreeId)) {
            before.set(worktreeId, this.currentSessionTitlePublisher(worktreeId, false)?.surfaceIds)
          }
        }
      },
      republish: (alreadyChanged = new Set()) => {
        const touched = oracleBefore ? new Set<string>() : null
        if (before.size > 0) {
          const mainWrites = this.captureMainOwnership()
          for (const [worktreeId, previous] of before) {
            if (alreadyChanged.has(worktreeId)) {
              continue
            }
            const next = this.currentSessionTitlePublisher(
              worktreeId,
              mainWrites(worktreeId)
            )?.surfaceIds
            if (surfaceIdsDiffer(previous, next)) {
              // Retained rows can stay identical while their publisher stops resolving titles. Title
              // publishers are the host's windows, whose snapshots are the host's list.
              this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
              touched?.add(worktreeId)
            }
          }
        }
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          oracleBefore &&
          touched
        ) {
          const oracleAfter = this.captureSessionTitleAuthority()
          const expected = new Set<string>()
          for (const worktreeId of new Set([...oracleBefore.keys(), ...oracleAfter.keys()])) {
            if (
              !alreadyChanged.has(worktreeId) &&
              surfaceIdsDiffer(oracleBefore.get(worktreeId), oracleAfter.get(worktreeId))
            ) {
              expected.add(worktreeId)
            }
          }
          verifyScopedSessionTitleAuthority(touched, expected)
        }
      }
    }
  }

  protected republishSessionTitleAuthorityChanges(
    before: SessionTitleAuthority,
    alreadyChanged: ReadonlySet<string> = new Set()
  ): void {
    const after = this.captureSessionTitleAuthority()
    for (const worktreeId of new Set([...before.keys(), ...after.keys()])) {
      if (
        !alreadyChanged.has(worktreeId) &&
        surfaceIdsDiffer(before.get(worktreeId), after.get(worktreeId))
      ) {
        // Retained rows can stay identical while their publisher stops resolving titles. Title
        // publishers are the host's windows, whose snapshots are the host's list.
        this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
      }
    }
  }
}
