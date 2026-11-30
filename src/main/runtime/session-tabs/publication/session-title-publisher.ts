import { OrcaRuntimeWithStopTerminalsForProject } from '../../terminal/stop/project-terminal-stop'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isMainLayoutCacheOracleEnabled } from '../../terminal/surface/layout-cache-oracle-gate'
import { verifyTitleSurfacesCache } from '../../terminal/surface/terminal-surface-oracle'
import { verifySessionTitleAuthority } from '../../terminal/surface/graph-sync-cache-oracle'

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

export abstract class OrcaRuntimeWithSessionTitleAuthority extends OrcaRuntimeWithStopTerminalsForProject {
  private currentSessionTitlePublisher(
    worktreeId: string,
    mainWrites = this.mainWritesSessionRows(worktreeId)
  ): SessionTitlePublisher | undefined {
    const publisher = mainWrites
      ? this.mainRowsTitlePublisher(worktreeId)
      : this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)?.titlePublisher
    return (
      (publisher &&
        this.graphStatus === 'ready' &&
        publisher.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        publisher.windowId === this.authoritativeWindowId &&
        publisher.rendererGeneration === this.rendererGeneration &&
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
      this.hasAuthoritativeWindow() &&
      this.currentSessionTitlePublisher(worktreeId)?.surfaceIds.has(surfaceId)
    )
  }

  protected captureSessionTitleAuthority(): SessionTitleAuthority {
    const authority = new Map<string, ReadonlySet<string>>()
    const mainWrites = this.captureMainOwnership()
    // Main's rows publish titles only under the ready authoritative window's generation.
    const mainPublishes =
      this.graphStatus === 'ready' &&
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.rendererGeneration !== null
    const capture = (worktreeId: string, main: boolean): void => {
      const rows = main ? this.mobileSessionTabsByWorktree.get(worktreeId) : undefined
      // The close callback can run after the OS window is gone; ready still names its last publication.
      const ids = main
        ? mainPublishes && rows
          ? titleSurfacesOf(rows)
          : undefined
        : this.currentSessionTitlePublisher(worktreeId, false)?.surfaceIds
      if (ids?.size) {
        authority.set(worktreeId, ids)
      }
    }
    for (const worktreeId of this.acceptedRendererMobileSnapshotByWorktree.keys()) {
      capture(worktreeId, mainWrites(worktreeId))
    }
    for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
      if (
        mainWrites(worktreeId) &&
        !this.acceptedRendererMobileSnapshotByWorktree.has(worktreeId)
      ) {
        capture(worktreeId, true)
      }
    }
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      verifySessionTitleAuthority(authority, this.recomputeSessionTitleAuthority())
    }
    return authority
  }

  /** The authority as each workspace's publisher answers it, for the oracle. */
  private recomputeSessionTitleAuthority(): SessionTitleAuthority {
    const authority = new Map<string, ReadonlySet<string>>()
    const mainWrites = this.captureMainOwnership()
    const worktreeIds = new Set(this.acceptedRendererMobileSnapshotByWorktree.keys())
    for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
      if (mainWrites(worktreeId)) {
        worktreeIds.add(worktreeId)
      }
    }
    for (const worktreeId of worktreeIds) {
      const ids = this.currentSessionTitlePublisher(worktreeId, mainWrites(worktreeId))?.surfaceIds
      if (ids?.size) {
        authority.set(worktreeId, ids)
      }
    }
    return authority
  }

  protected republishSessionTitleAuthorityChanges(
    before: SessionTitleAuthority,
    alreadyChanged: ReadonlySet<string> = new Set()
  ): void {
    const after = this.captureSessionTitleAuthority()
    const compare = (worktreeId: string): void => {
      const previous = before.get(worktreeId)
      const next = after.get(worktreeId)
      if (
        !alreadyChanged.has(worktreeId) &&
        previous !== next &&
        (previous?.size !== next?.size || (previous && [...previous].some((id) => !next?.has(id))))
      ) {
        // Retained rows can stay identical while their publisher stops resolving titles.
        this.touchMobileSessionTabsForWorktree(worktreeId)
      }
    }
    for (const worktreeId of before.keys()) {
      compare(worktreeId)
    }
    for (const worktreeId of after.keys()) {
      if (!before.has(worktreeId)) {
        compare(worktreeId)
      }
    }
  }
}
