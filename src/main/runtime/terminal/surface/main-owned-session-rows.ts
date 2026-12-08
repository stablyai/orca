// Main's session.tabs rows for the workspaces it owns. A layout write re-rows only the workspaces whose inputs it changed,
// so a write's cost does not grow with the number of workspaces.

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { WORKTREE_METADATA_DOMAINS } from '../../../persistence/profile-save-domains'
import { withMainRowFacts } from '../../session-tabs/layout/main-session-tab-rows'
import { mobileSnapshotUnchanged } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { TerminalSurfaceIndex } from './terminal-surface-index'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { verifyMainOwnedSessionRowsState } from './terminal-surface-oracle'

function sameInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((input, index) => input === right[index])
}

type ExternalRowCursor = { globalToken: string; viewCursor: number; heldCursor: number }

export type ExternalRowChangeDeps = {
  store: () => {
    onStateWritten?: (listener: (domains?: readonly string[]) => void) => () => void
  } | null
  viewReports: {
    readonly changeCursor: number
    changedWorkspacesSince: (cursor: number) => ReadonlySet<string> | null
  }
  heldRows: {
    readonly changeCursor: number
    changedWorktreesSince: (cursor: number) => ReadonlySet<string> | null
  }
  hasHostWindow: () => boolean
  rendererGeneration: () => string | null
}

const WORKTREE_METADATA_DOMAIN_SET: ReadonlySet<string> = new Set(WORKTREE_METADATA_DOMAINS)

/** Tracks per-worktree external row input changes (view reports + held rows) and global window/meta invalidations. */
export function createMainRowExternalChangeReader(
  deps: ExternalRowChangeDeps
): (since: unknown) => { cursor: unknown; dirty: ReadonlySet<string> | null } | undefined {
  let worktreeMetaVersion = 0
  let watchedStore: unknown = null
  let stopWatching: (() => void) | null = null
  return (since: unknown) => {
    const store = deps.store()
    if (store && !store.onStateWritten) {
      return undefined
    }
    if (store !== watchedStore) {
      stopWatching?.()
      stopWatching =
        store?.onStateWritten?.((domains) => {
          if (
            domains === undefined ||
            domains.some((domain) => WORKTREE_METADATA_DOMAIN_SET.has(domain))
          ) {
            worktreeMetaVersion++
          }
        }) ?? null
      watchedStore = store
      worktreeMetaVersion++
    }
    const globalToken = `${deps.hasHostWindow() ? 1 : 0}:${deps.rendererGeneration() ?? ''}:${worktreeMetaVersion}`
    const cursor: ExternalRowCursor = {
      globalToken,
      viewCursor: deps.viewReports.changeCursor,
      heldCursor: deps.heldRows.changeCursor
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque cursor created by this reader.
    const prev = since as ExternalRowCursor | undefined
    if (!prev || prev.globalToken !== globalToken) {
      return { cursor, dirty: null }
    }
    const viewDirty = deps.viewReports.changedWorkspacesSince(prev.viewCursor)
    const heldDirty = deps.heldRows.changedWorktreesSince(prev.heldCursor)
    if (!viewDirty || !heldDirty) {
      return { cursor, dirty: null }
    }
    const dirty =
      viewDirty.size === 0
        ? heldDirty
        : heldDirty.size === 0
          ? viewDirty
          : new Set([...viewDirty, ...heldDirty])
    return { cursor, dirty }
  }
}

export class MainOwnedSessionRows {
  /** Per workspace: what its held rows were last projected from, the rows stored then, and
   *  whether no client view was reported for them (the host's own view). */
  private rowsFrom = new Map<
    string,
    {
      rowInputs: readonly unknown[]
      view: unknown
      fromWindow: boolean | undefined
      instanceId: string | undefined
      held: RuntimeMobileSessionTabsSnapshot | undefined
      unreported: boolean
      hasBrowserRows: boolean
    }
  >()
  /** The worktreeIds set last checked for removed workspaces; an identical set means none left. */
  private checkedWorktrees: ReadonlySet<string> | null = null
  private checkedRevision = -1
  private allSeeded = false
  private readonly browserWorktrees = new Set<string>()
  private externalCursor: unknown = undefined

  constructor(
    private readonly index: TerminalSurfaceIndex,
    private readonly host: MainTerminalSurfacesHost
  ) {}

  /** Main's rows for its workspaces (all, or those named): its layout under the winning client
   *  view, stamped in the held publication's epoch with the next version. `changedOnly`: skip a
   *  workspace whose inputs and held rows are what its rows were last made from.
   *  Returns true when any held snapshot changed. */
  refresh(only?: Iterable<string>, changedOnly = false): boolean {
    let anyChanged = false
    const surfaces = this.index.surfaces()
    const held = this.host.heldRows()
    const targetOnly = only ? [...only] : undefined
    const previouslyOwned =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
        ? new Set(this.rowsFrom.keys())
        : null
    const external = !targetOnly ? this.host.externalRowChanges?.(this.externalCursor) : undefined
    const sameWorktrees = surfaces.worktreeIds === this.checkedWorktrees
    // Forget removed workspaces whenever the owned set was rebuilt (size alone misses replacements).
    if (!sameWorktrees) {
      for (const gone of this.rowsFrom.keys()) {
        if (!surfaces.worktreeIds.has(gone)) {
          this.rowsFrom.delete(gone)
          this.browserWorktrees.delete(gone)
          // Its last tab closed, so main holds no layout for it: no closed row may stay listed.
          if (this.write(gone, held.get(gone), emptyRows(gone))) {
            anyChanged = true
          }
        }
      }
      this.checkedWorktrees = surfaces.worktreeIds
      this.allSeeded = false
    }
    const incrementalWorktrees =
      !targetOnly && changedOnly && sameWorktrees
        ? this.index.changedWorktreesSince(this.checkedRevision)
        : null
    if (!targetOnly) {
      this.checkedRevision = this.index.revisionNow()
    }
    const externalDirty = external?.dirty ?? null
    const canIncremental =
      changedOnly && sameWorktrees && this.allSeeded && incrementalWorktrees && externalDirty
    if (!targetOnly && !canIncremental) {
      recordLayoutFallback('session_rows.full_refresh')
    }
    const candidates: Iterable<string> =
      targetOnly ??
      (canIncremental
        ? externalDirty.size === 0 && this.browserWorktrees.size === 0
          ? incrementalWorktrees
          : new Set([...incrementalWorktrees, ...externalDirty, ...this.browserWorktrees])
        : surfaces.worktreeIds)
    for (const worktreeId of candidates) {
      if (!surfaces.worktreeIds.has(worktreeId)) {
        continue
      }
      const report = this.host.viewOf(worktreeId)
      const previous = held.get(worktreeId)
      const instanceId = this.host.worktreeInstanceId(worktreeId)
      const last = this.rowsFrom.get(worktreeId)
      // Live browser guests update title/loading outside layout writes, so never skip workspaces holding browser rows.
      if (
        changedOnly &&
        last &&
        !last.hasBrowserRows &&
        last.held === previous &&
        last.view === report?.view &&
        last.fromWindow === report?.fromWindow &&
        last.instanceId === instanceId
      ) {
        if (incrementalWorktrees !== null && !incrementalWorktrees.has(worktreeId)) {
          continue
        }
        const rowInputs = this.index.rowInputsOf(worktreeId) ?? []
        if (sameInputs(last.rowInputs, rowInputs)) {
          continue
        }
      }
      const rowInputs = this.index.rowInputsOf(worktreeId) ?? []
      const unreported = !report
      // The host's own view keeps the tab it showed; a departed client's pick is not kept.
      const shown = unreported && last?.unreported ? previous : undefined
      const projected = this.index.lastSessionTabsOf(worktreeId, report?.view, shown)
      if (
        this.write(
          worktreeId,
          previous,
          projected,
          report,
          // When `shown` is absent, `projected` is already main's order projection for `report?.view`.
          shown === undefined ? (projected ?? undefined) : undefined
        )
      ) {
        anyChanged = true
      }
      const nextHeld = held.get(worktreeId)
      const hasBrowserRows =
        (this.index.lastOwnedProjectionOf(worktreeId)?.workspace.browserTabs?.length ?? 0) > 0 ||
        (nextHeld?.tabs.some((tab) => tab.type === 'browser') ?? false)
      if (hasBrowserRows) {
        this.browserWorktrees.add(worktreeId)
      } else {
        this.browserWorktrees.delete(worktreeId)
      }
      this.rowsFrom.set(worktreeId, {
        rowInputs,
        view: report?.view,
        fromWindow: report?.fromWindow,
        instanceId,
        held: nextHeld,
        unreported,
        hasBrowserRows
      })
    }
    if (!targetOnly) {
      this.allSeeded = true
      this.externalCursor = this.host.externalRowChanges?.(undefined)?.cursor
    }
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      const targets = targetOnly
        ? new Set(targetOnly)
        : new Set([...surfaces.worktreeIds, ...(previouslyOwned ?? [])])
      this.verifyTargets(
        surfaces,
        targets,
        targetOnly ? 'refresh-subset' : changedOnly ? 'refresh-changed' : 'refresh-all'
      )
    }
    return anyChanged
  }

  /** Verify every owned workspace against a full recompute. */
  verifyAll(context: string): void {
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isMainLayoutCacheOracleEnabled()
    ) {
      const surfaces = this.index.surfaces()
      this.verifyTargets(surfaces, new Set(surfaces.worktreeIds), context)
    }
  }

  private verifyTargets(
    surfaces: ReturnType<TerminalSurfaceIndex['surfaces']>,
    targetWorktrees: ReadonlySet<string>,
    context: string
  ): void {
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      const unreported = new Set<string>()
      for (const [worktreeId, entry] of this.rowsFrom) {
        if (entry.unreported) {
          unreported.add(worktreeId)
        }
      }
      verifyMainOwnedSessionRowsState({
        index: this.index,
        host: this.host,
        surfaces,
        targetWorktrees,
        unreportedWorktrees: unreported,
        context
      })
    }
  }

  private write(
    worktreeId: string,
    previous: RuntimeMobileSessionTabsSnapshot | undefined,
    projected: ReturnType<TerminalSurfaceIndex['lastSessionTabsOf']>,
    report = this.host.viewOf(worktreeId),
    projectedOrder?: NonNullable<ReturnType<TerminalSurfaceIndex['lastSessionTabsOf']>>
  ): boolean {
    if (!projected || (!previous && projected.tabs.length === 0)) {
      return false
    }
    const rows = withMainRowFacts(projected, {
      windowView: report?.fromWindow ? report.view : null,
      held: previous,
      keepsRuntimePage: (row) => !!previous && this.host.keepsRuntimePage(previous, row),
      runtimePageIds: () => this.host.runtimePageIds(worktreeId),
      livePage: this.host.livePage
    })
    const instanceId = this.host.worktreeInstanceId(worktreeId)
    const next = this.host.fenceRows({
      ...rows,
      worktree: worktreeId,
      ...(instanceId ? { worktreeInstanceId: instanceId } : {}),
      publicationEpoch: this.host.publicationEpoch(previous?.publicationEpoch),
      snapshotVersion: (previous?.snapshotVersion ?? 0) + 1,
      ...(previous?.retiredTerminalSurfaces
        ? { retiredTerminalSurfaces: previous.retiredTerminalSurfaces }
        : {})
    })
    // A new publisher (window attached, reloaded or closed) re-stamps rows whose content is the same.
    if (!previous || !mobileSnapshotUnchanged(previous, next)) {
      return this.host.replaceHeldRows(worktreeId, next, projectedOrder) !== false
    }
    return false
  }
}

/** A workspace main holds no layout for: only runtime pages it never listed keep a row. */
function emptyRows(
  worktreeId: string
): NonNullable<ReturnType<TerminalSurfaceIndex['lastSessionTabsOf']>> {
  return {
    worktree: worktreeId,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabGroups: [],
    tabs: []
  }
}
