import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeGraphStatus
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowOwns } from '../person/person-workspace-target'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '#shared/workspace-layout/layout-cache-oracle-diff'
import { isMainLayoutCacheOracleEnabled } from '../../../persistence/terminal-topology/layout-cache-oracle-gate'
import { verifyTitleSurfacesCache } from '../../terminal/surface/terminal-surface-oracle'
import { verifyScopedSessionTitleAuthority } from '../../terminal/surface/graph-sync-cache-oracle'
import type { MobileSessionSnapshotsByWorktree } from './mobile-session-snapshots-by-worktree'
import type { TabListRef } from '../../../bots/team-share/teammate-rules'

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

export type SessionTitlePublishersHost = {
  getGraphStatus(): RuntimeGraphStatus
  getWindowId(): number | null
  getRendererGeneration(): string | null
  hasAuthoritativeWindow(): boolean
  readyWindowReports(worktreeId: string): boolean
  isCurrentPublisher(windowId: number, rendererGeneration: string): boolean
  getRows(): MobileSessionSnapshotsByWorktree
  getAcceptedWindowRows(): ReadonlyMap<string, { titlePublisher?: SessionTitlePublisher }>
  mainWritesRows(worktreeId: string): boolean
  captureMainOwnership(): (worktreeId: string) => boolean
  mainHasStarted(): boolean
  touchTabList(list: TabListRef): void
}

/** Which window resolves the session titles its rows say, and which tab lists reread when that changes. */
export class SessionTitlePublishers {
  constructor(private readonly host: SessionTitlePublishersHost) {}

  private currentPublisher(
    worktreeId: string,
    mainWrites = this.host.mainWritesRows(worktreeId)
  ): SessionTitlePublisher | undefined {
    const publisher = mainWrites
      ? this.mainRowsPublisher(worktreeId)
      : this.host.getAcceptedWindowRows().get(worktreeId)?.titlePublisher
    const matchesAuthoritative =
      publisher &&
      publisher.windowId === this.host.getWindowId() &&
      publisher.rendererGeneration === this.host.getRendererGeneration()
    const matchesSecondary =
      publisher && this.host.isCurrentPublisher(publisher.windowId, publisher.rendererGeneration)
    return (
      (publisher &&
        this.host.getGraphStatus() === 'ready' &&
        publisher.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        (matchesAuthoritative || matchesSecondary) &&
        publisher) ||
      undefined
    )
  }

  /** Main's rows follow the window's report: the window resolves the session names its rows say. */
  private mainRowsPublisher(worktreeId: string): SessionTitlePublisher | undefined {
    const rows = this.host.getRows().get(worktreeId)
    const windowId = this.host.getWindowId()
    const rendererGeneration = this.host.getRendererGeneration()
    if (windowId === null || rendererGeneration === null || !rows) {
      return undefined
    }
    return {
      windowId,
      rendererGeneration,
      surfaceIds: titleSurfacesOf(rows)
    }
  }

  resolvesTitleOf(worktreeId: string, surfaceId: string, mainWrites: boolean): boolean {
    return !!(
      windowOwns(worktreeId) &&
      this.host.hasAuthoritativeWindow() &&
      this.currentPublisher(worktreeId, mainWrites)?.surfaceIds.has(surfaceId)
    )
  }

  /** Unlike `resolvesTitleOf`, covers split tabs: the window's title sync names those too. */
  windowNamesTabsOf(worktreeId: string): boolean {
    return (
      windowOwns(worktreeId) &&
      this.host.getGraphStatus() === 'ready' &&
      this.host.hasAuthoritativeWindow() &&
      this.host.readyWindowReports(worktreeId)
    )
  }

  capture(): SessionTitleAuthority {
    const authority = new Map<string, ReadonlySet<string>>()
    if (
      this.host.getGraphStatus() !== 'ready' ||
      this.host.getWindowId() === null ||
      this.host.getWindowId() === HEADLESS_RUNTIME_WINDOW_ID
    ) {
      return authority
    }
    const mainWrites = this.host.captureMainOwnership()
    const worktreeIds = new Set(this.host.getAcceptedWindowRows().keys())
    for (const worktreeId of this.host.getRows().keys()) {
      if (mainWrites(worktreeId)) {
        worktreeIds.add(worktreeId)
      }
    }
    for (const worktreeId of worktreeIds) {
      // The close callback can run after the OS window is gone; ready still names its last publication.
      const ids = this.currentPublisher(worktreeId, mainWrites(worktreeId))?.surfaceIds
      if (ids?.size) {
        authority.set(worktreeId, ids)
      }
    }
    return authority
  }

  /** Track only mutated worktrees when authority globals stay fixed; null falls back to full capture. */
  beginScoped(
    windowId: number,
    rendererGeneration: string | null | undefined
  ): ScopedSessionTitleAuthority | null {
    if (
      this.host.getGraphStatus() !== 'ready' ||
      this.host.getWindowId() === null ||
      this.host.getWindowId() === HEADLESS_RUNTIME_WINDOW_ID ||
      windowId !== this.host.getWindowId() ||
      (rendererGeneration !== undefined &&
        rendererGeneration !== this.host.getRendererGeneration()) ||
      !this.host.mainHasStarted()
    ) {
      return null
    }
    const oracleBefore =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled() &&
      this.host.getRows().size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
        ? this.capture()
        : null
    const before = new Map<string, ReadonlySet<string> | undefined>()
    return {
      record: (worktreeId) => {
        if (!before.has(worktreeId)) {
          before.set(worktreeId, this.currentPublisher(worktreeId)?.surfaceIds)
        }
      },
      recordOwnershipChange: (previousOwned, nextOwned) => {
        if (previousOwned === nextOwned) {
          return
        }
        for (const worktreeId of previousOwned) {
          if (!nextOwned.has(worktreeId) && !before.has(worktreeId)) {
            before.set(worktreeId, this.currentPublisher(worktreeId, true)?.surfaceIds)
          }
        }
        for (const worktreeId of nextOwned) {
          if (!previousOwned.has(worktreeId) && !before.has(worktreeId)) {
            before.set(worktreeId, this.currentPublisher(worktreeId, false)?.surfaceIds)
          }
        }
      },
      republish: (alreadyChanged = new Set()) => {
        const touched = oracleBefore ? new Set<string>() : null
        if (before.size > 0) {
          const mainWrites = this.host.captureMainOwnership()
          for (const [worktreeId, previous] of before) {
            if (alreadyChanged.has(worktreeId)) {
              continue
            }
            const next = this.currentPublisher(worktreeId, mainWrites(worktreeId))?.surfaceIds
            if (surfaceIdsDiffer(previous, next)) {
              // Retained rows can stay identical while their publisher stops resolving titles. Title
              // publishers are the host's windows, whose snapshots are the host's list.
              this.host.touchTabList({ workspaceId: worktreeId, holder: undefined })
              touched?.add(worktreeId)
            }
          }
        }
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          oracleBefore &&
          touched
        ) {
          const oracleAfter = this.capture()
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

  republishChanges(
    before: SessionTitleAuthority,
    alreadyChanged: ReadonlySet<string> = new Set()
  ): void {
    const after = this.capture()
    for (const worktreeId of new Set([...before.keys(), ...after.keys()])) {
      if (
        !alreadyChanged.has(worktreeId) &&
        surfaceIdsDiffer(before.get(worktreeId), after.get(worktreeId))
      ) {
        // Retained rows can stay identical while their publisher stops resolving titles. Title
        // publishers are the host's windows, whose snapshots are the host's list.
        this.host.touchTabList({ workspaceId: worktreeId, holder: undefined })
      }
    }
  }
}
