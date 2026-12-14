// Tracks per-worktree external row input changes (view reports, held rows, meta instanceId)
// and live browser guest presence for MainOwnedSessionRows.

import { KeyedChangeJournal } from '../../../../shared/collections/keyed-change-journal'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  StateWriteOptions,
  WorktreeMetaWriteListener
} from '../../../persistence/loading-store/profile-writing/write-scheduling'
import { WORKTREE_METADATA_DOMAINS } from '../../../persistence/profile-save-domains'
import { isHeadlessBuiltPublication } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import type { TerminalSurfaceIndex } from './terminal-surface-index'

export function sameRowInputs(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((input, index) => input === right[index])
}

export function sameRowPublicationEpoch(left: string, right: string): boolean {
  return left === right || (isHeadlessBuiltPublication(left) && isHeadlessBuiltPublication(right))
}

/** A workspace main holds no layout for: only runtime pages it never listed keep a row. */
export function emptyMainSessionRows(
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

type ExternalRowCursor = {
  globalToken: string
  viewCursor: number
  heldCursor: number
  metaCursor: number
}

export type ExternalRowChangeDeps = {
  store: () => {
    onStateWritten?: (
      listener: (domains?: readonly string[], options?: StateWriteOptions) => void
    ) => () => void
    onWorktreeMetaWritten?: (listener: WorktreeMetaWriteListener) => () => void
  } | null
  viewReports: {
    readonly changeCursor: number
    changedWorkspacesSince: (cursor: number) => ReadonlySet<string> | null
  }
  heldRows: {
    readonly changeCursor: number
    changedWorktreesSince: (cursor: number) => ReadonlySet<string> | null
    readonly contentChangeCursor?: number
    changedContentWorktreesSince?: (cursor: number) => ReadonlySet<string> | null
  }
  hasHostWindow: () => boolean
  rendererGeneration: () => string | null
}

const WORKTREE_METADATA_DOMAIN_SET: ReadonlySet<string> = new Set(WORKTREE_METADATA_DOMAINS)

export function hasLiveBrowserGuest(
  host: MainTerminalSurfacesHost,
  worktreeId: string,
  held: RuntimeMobileSessionTabsSnapshot | undefined
): boolean {
  if (host.runtimePageIds(worktreeId).size > 0) {
    return true
  }
  if (!held) {
    return false
  }
  for (const tab of held.tabs) {
    if (tab.type !== 'browser') {
      continue
    }
    const live = host.livePage(tab)
    if (
      live.title !== undefined ||
      live.url !== undefined ||
      live.loading !== undefined ||
      live.faviconUrl !== undefined ||
      live.loadError !== undefined ||
      live.audible === true ||
      live.audioMuted === true ||
      live.certificateFailure !== null
    ) {
      return true
    }
  }
  return false
}

/** Tracks per-worktree external row input changes (view reports, held rows, meta instanceId) and global window/meta invalidations. */
export function createMainRowExternalChangeReader(
  deps: ExternalRowChangeDeps
): (since: unknown) => { cursor: unknown; dirty: ReadonlySet<string> | null } | undefined {
  let worktreeMetaVersion = 0
  let watchedStore: unknown = null
  let stopWatchingState: (() => void) | null = null
  let stopWatchingMeta: (() => void) | null = null
  const metaInstanceChanges = new KeyedChangeJournal(64)
  return (since: unknown) => {
    const store = deps.store()
    if (store && !store.onStateWritten) {
      return undefined
    }
    if (store !== watchedStore) {
      stopWatchingState?.()
      stopWatchingMeta?.()
      const hasMetaWatcher = typeof store?.onWorktreeMetaWritten === 'function'
      stopWatchingMeta =
        store?.onWorktreeMetaWritten?.(({ worktreeId, previous, next }) => {
          if (previous?.instanceId !== next.instanceId) {
            metaInstanceChanges.publish(new Set([worktreeId]))
          }
        }) ?? null
      stopWatchingState =
        store?.onStateWritten?.((domains, options) => {
          if (domains === undefined) {
            worktreeMetaVersion++
            return
          }
          if (!domains.some((domain) => WORKTREE_METADATA_DOMAIN_SET.has(domain))) {
            return
          }
          if (
            hasMetaWatcher &&
            (options?.preservesWorktreeMetaKeys === true ||
              options?.notifiesWorktreeMetaListeners === true) &&
            domains.every((domain) => WORKTREE_METADATA_DOMAIN_SET.has(domain))
          ) {
            return
          }
          if (options?.removedWorktreeMetaIds) {
            if (options.removedWorktreeMetaIds.size > 0) {
              metaInstanceChanges.publish(options.removedWorktreeMetaIds)
            }
            return
          }
          worktreeMetaVersion++
        }) ?? null
      watchedStore = store
      worktreeMetaVersion++
    }
    const globalToken = `${deps.hasHostWindow() ? 1 : 0}:${deps.rendererGeneration() ?? ''}:${worktreeMetaVersion}`
    const cursor: ExternalRowCursor = {
      globalToken,
      viewCursor: deps.viewReports.changeCursor,
      heldCursor: deps.heldRows.contentChangeCursor ?? deps.heldRows.changeCursor,
      metaCursor: metaInstanceChanges.cursor()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque cursor created by this reader.
    const prev = since as ExternalRowCursor | undefined
    if (!prev || prev.globalToken !== globalToken) {
      return { cursor, dirty: null }
    }
    const viewDirty = deps.viewReports.changedWorkspacesSince(prev.viewCursor)
    const heldDirty = deps.heldRows.changedContentWorktreesSince
      ? deps.heldRows.changedContentWorktreesSince(prev.heldCursor)
      : deps.heldRows.changedWorktreesSince(prev.heldCursor)
    const metaDirty = metaInstanceChanges.since(prev.metaCursor)
    if (!viewDirty || !heldDirty || !metaDirty) {
      return { cursor, dirty: null }
    }
    if (viewDirty.size === 0 && heldDirty.size === 0) {
      return { cursor, dirty: metaDirty }
    }
    if (metaDirty.size === 0) {
      const dirty =
        viewDirty.size === 0
          ? heldDirty
          : heldDirty.size === 0
            ? viewDirty
            : new Set([...viewDirty, ...heldDirty])
      return { cursor, dirty }
    }
    return { cursor, dirty: new Set([...viewDirty, ...heldDirty, ...metaDirty]) }
  }
}
