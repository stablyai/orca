import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  RuntimeLeafRecord,
  RuntimePtyTabCloseAuthority,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  ptyHoldsRecordedSurface,
  type PtySurfaceTopology
} from '../surface/pty-recorded-surface-topology'
import {
  beginParentSessionCloseFence,
  expandParentSessionLineageIds
} from './terminal-parent-session-fence'

export type ParentSessionBoundCleanupTarget = {
  handle: string
  worktreeId: string
  tabId: string | null
  orphaned: boolean
  savedOnly?: boolean
  ptyId: string | null
}

export type ParentSessionBoundCloseResult = {
  closed: boolean
  refusalReason?: string
}

export type ParentSessionTerminalCleanupRuntime = {
  listParentSessionBoundCleanupTargets(
    parentSessionIds: ReadonlySet<string>
  ): ParentSessionBoundCleanupTarget[]
  closeParentSessionBoundTerminal(
    target: ParentSessionBoundCleanupTarget
  ): Promise<ParentSessionBoundCloseResult>
}

type CleanupLeaf = Pick<RuntimeLeafRecord, 'worktreeId' | 'tabId' | 'leafId' | 'ptyId'>
type CleanupPty = Pick<
  RuntimePtyWorktreeRecord,
  'ptyId' | 'worktreeId' | 'connected' | 'parentSessionId' | 'parentSessionKeepOpen'
>

type CleanupCollectionSources<
  TLeaf extends CleanupLeaf = CleanupLeaf,
  TPty extends CleanupPty = CleanupPty
> = {
  leaves: Iterable<TLeaf>
  ptysById: ReadonlyMap<string, TPty>
  topology: PtySurfaceTopology
  paneOfPty: (pty: TPty) => {
    tabId: string | null
    paneKey: string | null
    recordedAtGraphSequence: number
  }
  getWorkspaceSessionForWorktree: (
    worktreeId: string
  ) => Pick<WorkspaceSessionState, 'tabsByWorktree'> | null | undefined
  workspaceSessions?: Iterable<Pick<WorkspaceSessionState, 'tabsByWorktree'>>
  issuePtyHandle: (pty: TPty) => string
  issueLeafHandle: (leaf: TLeaf) => string
}

/** Collect all non-kept-open, unpinned bound tabs and orphaned PTYs without global summary caps or unrelated PTY throws. */
export function collectParentSessionBoundCleanupTargets<
  TLeaf extends CleanupLeaf,
  TPty extends CleanupPty
>(
  parentSessionIds: ReadonlySet<string>,
  sources: CleanupCollectionSources<TLeaf, TPty>
): ParentSessionBoundCleanupTarget[] {
  const targets: ParentSessionBoundCleanupTarget[] = []
  const seenTabs = new Set<string>()
  const seenPtyIds = new Set<string>()
  const savedTabOf = (worktreeId: string, tabId: string | null | undefined) =>
    tabId
      ? sources
          .getWorkspaceSessionForWorktree(worktreeId)
          ?.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
      : undefined
  const claimTab = (worktreeId: string, tabId: string): boolean => {
    const key = `${worktreeId}\0${tabId}`
    if (seenTabs.has(key)) {
      return false
    }
    seenTabs.add(key)
    return true
  }
  for (const leaf of sources.leaves) {
    const pty = leaf.ptyId ? (sources.ptysById.get(leaf.ptyId) ?? null) : null
    const savedTab = savedTabOf(leaf.worktreeId, leaf.tabId)
    const ownerId = pty?.parentSessionId ?? savedTab?.parentSessionId ?? null
    if (!ownerId || !parentSessionIds.has(ownerId)) {
      continue
    }
    if (pty) {
      seenPtyIds.add(pty.ptyId)
    }
    if (
      pty?.parentSessionKeepOpen ||
      savedTab?.parentSessionKeepOpen ||
      savedTab?.isPinned ||
      !claimTab(leaf.worktreeId, leaf.tabId)
    ) {
      continue
    }
    targets.push({
      handle: pty ? sources.issuePtyHandle(pty) : sources.issueLeafHandle(leaf),
      worktreeId: leaf.worktreeId,
      tabId: leaf.tabId,
      orphaned: false,
      ptyId: pty?.ptyId ?? null
    })
  }
  for (const pty of sources.ptysById.values()) {
    if (!pty.connected || seenPtyIds.has(pty.ptyId)) {
      continue
    }
    const recorded = sources.paneOfPty(pty)
    const orphaned = !ptyHoldsRecordedSurface(pty.ptyId, recorded, sources.topology)
    const savedTab = orphaned ? undefined : savedTabOf(pty.worktreeId, recorded.tabId)
    const ownerId = pty.parentSessionId ?? savedTab?.parentSessionId ?? null
    if (
      !ownerId ||
      !parentSessionIds.has(ownerId) ||
      pty.parentSessionKeepOpen ||
      savedTab?.parentSessionKeepOpen ||
      savedTab?.isPinned
    ) {
      continue
    }
    if (!orphaned && recorded.tabId && !claimTab(pty.worktreeId, recorded.tabId)) {
      continue
    }
    targets.push({
      handle: sources.issuePtyHandle(pty),
      worktreeId: pty.worktreeId,
      tabId: orphaned ? null : (recorded.tabId ?? null),
      orphaned,
      ptyId: pty.ptyId
    })
  }
  for (const session of sources.workspaceSessions ?? []) {
    for (const [worktreeId, tabs] of Object.entries(session.tabsByWorktree)) {
      for (const tab of tabs) {
        if (
          !tab.parentSessionId ||
          !parentSessionIds.has(tab.parentSessionId) ||
          tab.parentSessionKeepOpen ||
          tab.isPinned ||
          !claimTab(worktreeId, tab.id)
        ) {
          continue
        }
        targets.push({
          handle: tab.id,
          worktreeId,
          tabId: tab.id,
          orphaned: false,
          savedOnly: true,
          ptyId: null
        })
      }
    }
  }
  return targets
}

type TerminalCloseOutcome = Pick<
  RuntimeTerminalClose,
  'ptyKilled' | 'ptyStopVerdict' | 'ptyStopReason' | 'pendingKillRecorded'
>

function toBoundCloseResult(
  result: TerminalCloseOutcome,
  requireStopProof: boolean
): ParentSessionBoundCloseResult {
  if (result.ptyStopVerdict) {
    return { closed: false, refusalReason: result.ptyStopReason ?? result.ptyStopVerdict }
  }
  if (requireStopProof && !result.ptyKilled && !result.pendingKillRecorded) {
    return { closed: false, refusalReason: result.ptyStopReason ?? 'pty-not-stopped' }
  }
  return { closed: true }
}

/** Close a live tab, saved-only tab, or orphaned/workspace-less PTY during parent cleanup without half-killing pinned tabs. */
export async function executeParentSessionBoundClose(
  target: ParentSessionBoundCleanupTarget,
  ports: {
    closeTerminal: (handle: string) => Promise<TerminalCloseOutcome>
    closeTerminalTab: (handle: string) => Promise<TerminalCloseOutcome>
    closeSavedTab?: (worktreeId: string, tabId: string) => Promise<ParentSessionBoundCloseResult>
    getLivePtyForHandle: (handle: string) => {
      pty: Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'incarnationId' | 'worktreeId'>
    } | null
    closeMobileSessionTab: (
      worktreeSelector: string,
      tabId: string,
      options: { reason: 'user'; expectedPtyCloseAuthority?: RuntimePtyTabCloseAuthority }
    ) => Promise<{ refusalReason?: string }>
    removeTeamForLeaderHandle: (handle: string) => void
  }
): Promise<ParentSessionBoundCloseResult> {
  if (target.savedOnly && target.tabId && target.worktreeId) {
    if (ports.closeSavedTab) {
      return ports.closeSavedTab(target.worktreeId, target.tabId)
    }
    const outcome = await ports.closeMobileSessionTab(`id:${target.worktreeId}`, target.tabId, {
      reason: 'user'
    })
    return outcome.refusalReason
      ? { closed: false, refusalReason: outcome.refusalReason }
      : { closed: true }
  }
  if (target.orphaned || !target.tabId || !target.worktreeId) {
    return toBoundCloseResult(await ports.closeTerminal(target.handle), true)
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    return toBoundCloseResult(await ports.closeTerminalTab(target.handle), false)
  }
  const pty = ports.getLivePtyForHandle(target.handle)
  const authority: RuntimePtyTabCloseAuthority | undefined = pty
    ? {
        handle: target.handle,
        ptyId: pty.pty.ptyId,
        incarnationId: pty.pty.incarnationId,
        worktreeId: pty.pty.worktreeId
      }
    : undefined
  const outcome = await ports.closeMobileSessionTab(`id:${target.worktreeId}`, target.tabId, {
    reason: 'user',
    ...(authority ? { expectedPtyCloseAuthority: authority } : {})
  })
  if (outcome.refusalReason) {
    console.warn('[terminal-parent-session] tab close refused during parent cleanup', {
      handle: target.handle,
      tabId: target.tabId,
      refusalReason: outcome.refusalReason
    })
    return { closed: false, refusalReason: outcome.refusalReason }
  }
  ports.removeTeamForLeaderHandle(target.handle)
  return { closed: true }
}

/** Close non-kept-open, unpinned terminals bound to explicitly closed or deleted parent sessions (across `/clear` lineage). */
export async function closeTerminalsBoundToParentSessions(
  runtime: Partial<ParentSessionTerminalCleanupRuntime>,
  sessionIds: readonly string[],
  opts: { preExpandedIds?: ReadonlySet<string> } = {}
): Promise<void> {
  const targetSessionIds = opts.preExpandedIds ?? expandParentSessionLineageIds(sessionIds)
  if (targetSessionIds.size === 0) {
    return
  }
  const fence = beginParentSessionCloseFence(targetSessionIds, { markClosedImmediately: true })
  try {
    if (!runtime.listParentSessionBoundCleanupTargets || !runtime.closeParentSessionBoundTerminal) {
      return
    }
    let targets: ParentSessionBoundCleanupTarget[]
    try {
      targets = runtime.listParentSessionBoundCleanupTargets(targetSessionIds)
    } catch (error) {
      console.warn('[terminal-parent-session] failed listing bound terminals for closed session', {
        sessionIds: [...targetSessionIds],
        error
      })
      return
    }
    const seen = new Set<string>()
    for (const target of targets) {
      const dedupeKey =
        target.tabId && !target.orphaned
          ? `tab:${target.worktreeId}:${target.tabId}`
          : `handle:${target.handle}`
      if (seen.has(dedupeKey)) {
        continue
      }
      seen.add(dedupeKey)
      try {
        await runtime.closeParentSessionBoundTerminal(target)
      } catch (error) {
        console.warn('[terminal-parent-session] failed closing bound terminal for closed session', {
          handle: target.handle,
          tabId: target.tabId,
          error
        })
      }
    }
  } finally {
    fence.release()
  }
}
