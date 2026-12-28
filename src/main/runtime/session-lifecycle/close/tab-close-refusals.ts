import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import type { TerminalCloseMatch } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import { findAddressedSessionTab } from '../../session-tabs/layout/addressed-session-tab'
import type { PtyTabCloseSurfaces } from '../../session-tabs/terminal-retirement/pty-tab-close-surfaces'
import {
  adjudicateAbsentMobileSessionTabClose,
  resolveMobileSessionLifecycleCloseContext,
  type MobileSessionLifecycleCloseContext,
  type MobileSessionLifecycleCloseHost
} from './mobile-session-lifecycle-close-adjudication'
import {
  refusedMobileSessionTabClose,
  type MobileSessionTabCloseOptions,
  type MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

type SessionTab = RuntimeMobileSessionSnapshotTab
export type AuthorizedSurface = ReturnType<PtyTabCloseSurfaces['resolve']>

/** A close as asked, and what main lists and knows running when it decides. */
export type TabCloseAsk = {
  readonly worktreeId: string
  readonly tabId: string
  readonly options: MobileSessionTabCloseOptions
  /** The terminals this machine still runs; null when that could not be read. */
  readonly observedPtyIds: ReadonlySet<string> | null
  readonly snapshot: RuntimeMobileSessionTabsSnapshot | undefined
  readonly tab: SessionTab | undefined
  /** The terminal and pane the caller proved it still means. */
  readonly authorized: AuthorizedSurface
}
type ListedAskOf<Tab extends SessionTab> = TabCloseAsk & {
  readonly snapshot: RuntimeMobileSessionTabsSnapshot
  readonly tab: Tab
}
export type TerminalAsk = ListedAskOf<RuntimeMobileSessionTerminalTab>
/** A page, chat or file, which run no terminal. */
export type DocumentAsk = ListedAskOf<Exclude<SessionTab, RuntimeMobileSessionTerminalTab>>
type ListedAsk = TerminalAsk | DocumentAsk

/** Reads what a close names, and refuses one that names something else by now or cannot authorize it. */
export class TabCloseRefusals {
  constructor(
    private readonly deps: Pick<SessionTabClosingDeps, 'records' | 'tabs' | 'tabEdits' | 'ptyHost'>,
    private readonly ptySurfaces: PtyTabCloseSurfaces
  ) {}

  refuseUnfounded(
    worktreeId: string,
    { reason, expectedPublicationEpoch }: MobileSessionTabCloseOptions,
    observedPtyIds: ReadonlySet<string> | null
  ): MobileSessionTabCloseOutcome | null {
    const snapshot = this.deps.tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const refusal =
      !isUserClose(reason) && observedPtyIds === null
        ? 'unknown-liveness'
        : // COMPAT(session-tabs-clients): session.tabs clients' publication fence on closes; remove once no supported client (phone or older desktop) speaks session.tabs.
          expectedPublicationEpoch !== undefined &&
            snapshot?.publicationEpoch !== expectedPublicationEpoch
          ? 'stale-publication'
          : null
    if (!refusal) {
      return null
    }
    // Keep-on-unknown must restore the mirror the caller already pruned.
    this.deps.tabs.republishMobileSessionTabsSnapshot(worktreeId)
    return refusedMobileSessionTabClose(refusal, { snapshotRepublished: Boolean(snapshot) })
  }

  read(
    worktreeId: string,
    tabId: string,
    options: MobileSessionTabCloseOptions,
    observedPtyIds: ReadonlySet<string> | null
  ): TabCloseAsk {
    const snapshot = this.deps.tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const authorized = this.resolveAuthority(options)
    return {
      worktreeId,
      tabId,
      options,
      observedPtyIds,
      snapshot,
      authorized,
      tab: options.expectedPtyCloseAuthority
        ? authorized?.surface.tab
        : findAddressedSessionTab(snapshot?.tabs, tabId)
    }
  }

  resolveAuthority({ expectedPtyCloseAuthority }: MobileSessionTabCloseOptions) {
    return expectedPtyCloseAuthority ? this.ptySurfaces.resolve(expectedPtyCloseAuthority) : null
  }

  answerAbsent(ask: TabCloseAsk): MobileSessionTabCloseOutcome {
    const { worktreeId, snapshot, options } = ask
    return adjudicateAbsentMobileSessionTabClose({
      host: this.livenessReads(),
      context: this.livenessOf(ask),
      worktreeId,
      snapshot,
      reason: options.reason,
      addressedByPtyCloseAuthority: options.expectedPtyCloseAuthority !== undefined
    })
  }

  /** Null refuses a stale handle. Only user closes carry a stop target to the window. */
  expectedTerminal({
    worktreeId,
    observedPtyIds,
    options,
    snapshot,
    tab
  }: ListedAsk): TerminalCloseMatch | null | undefined {
    const { sessionRowTerminals } = this.deps.tabEdits
    const { expectedTerminalHandle } = options
    if (!expectedTerminalHandle) {
      return undefined
    }
    if (tab.type !== 'terminal') {
      return null
    }
    if (typeof expectedTerminalHandle !== 'string') {
      if ('emptyLeafId' in expectedTerminalHandle) {
        if (
          !isUserClose(options.reason) ||
          tab.leafId !== expectedTerminalHandle.emptyLeafId ||
          tab.ptyId ||
          tab.incarnationId ||
          tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]
        ) {
          return null
        }
        return { worktreeId, leafId: tab.leafId, ptyId: null, incarnationId: null }
      }
      const { dormantSshPtyId: ptyId } = expectedTerminalHandle
      // Only the same dormant SSH binding can be stopped without a live handle.
      if (
        !isUserClose(options.reason) ||
        tab.ptyId !== ptyId ||
        !parseAppSshPtyId(ptyId) ||
        observedPtyIds?.has(ptyId)
      ) {
        return null
      }
      const { records, tabs } = this.deps
      const pty = records.ptysById.get(ptyId)
      if (pty && !tabs.findPtyForMobileTerminalTab(worktreeId, tab)) {
        return null
      }
      return {
        worktreeId,
        leafId: tab.leafId,
        ptyId,
        incarnationId: pty?.incarnationId ?? null,
        dormant: true
      }
    }
    if (isUserClose(options.reason)) {
      // The mobile projection uses the live leaf while its published row catches up.
      const { records, ptyHost } = this.deps
      const ptyId = records.leaves.get(records.getLeafKey(tab.parentTabId, tab.leafId))?.ptyId
      const current =
        ptyId &&
        ptyId !== tab.ptyId &&
        (ptyHost.ptyController?.getPtyAvailability?.(ptyId) ??
          records.ptysById.get(ptyId)?.connected)
          ? { ...tab, ptyId }
          : tab
      return sessionRowTerminals.matchingTerminal(
        worktreeId,
        current,
        expectedTerminalHandle,
        snapshot.publicationEpoch?.startsWith('headless') === false
      )
    }
    const retained = snapshot.tabs.some(
      (row) =>
        row.type === 'terminal' &&
        row.parentTabId === tab.parentTabId &&
        sessionRowTerminals.matchingTerminal(worktreeId, row, expectedTerminalHandle)
    )
    return retained ? undefined : null
  }

  refuseStaleTerminal(worktreeId: string): MobileSessionTabCloseOutcome {
    this.deps.tabs.republishMobileSessionTabsSnapshot(worktreeId)
    return refusedMobileSessionTabClose('stale-terminal', { snapshotRepublished: true })
  }

  /** A client's report that a terminal ended cannot authorize killing a live one, nor retire a window's tab. */
  refuseEcho(ask: TerminalAsk, closesTab: boolean): MobileSessionTabCloseOutcome | null {
    const { worktreeId, tabId, tab } = ask
    const { parentLeaves, leafHasConnectedPty } = this.livenessOf(ask)
    if (parentLeaves.some(leafHasConnectedPty)) {
      // Refuse dead-leaf echoes under live siblings, but do not republish the dead leaf or clients loop refuse/republish/echo.
      const namesDeadPane = tab.id === tabId && !leafHasConnectedPty(tab)
      if (!namesDeadPane) {
        this.deps.tabs.republishMobileSessionTabsSnapshot(worktreeId)
      }
      return refusedMobileSessionTabClose('live-host-pty', { snapshotRepublished: !namesDeadPane })
    }
    return !closesTab || this.deps.records.windowTabs.has(tab.parentTabId)
      ? refusedMobileSessionTabClose('retirement-owner')
      : null
  }

  private livenessOf(ask: TabCloseAsk): MobileSessionLifecycleCloseContext {
    const { worktreeId, tabId, observedPtyIds, snapshot, tab, authorized } = ask
    return resolveMobileSessionLifecycleCloseContext({
      host: this.livenessReads(),
      worktreeId,
      tabId,
      tab,
      authorityTab: authorized?.surface.tab,
      snapshot,
      observedPtyIds
    })
  }

  private livenessReads(): MobileSessionLifecycleCloseHost {
    const { records, tabs } = this.deps
    return {
      tabs: records.windowTabs,
      leaves: records.leaves,
      ptysById: records.ptysById,
      findPtyForMobileTerminalTab: (...row) => tabs.findPtyForMobileTerminalTab(...row),
      republishSnapshot: (worktreeId) => tabs.republishMobileSessionTabsSnapshot(worktreeId)
    }
  }
}

export function isListed(ask: TabCloseAsk): ask is ListedAsk {
  return ask.snapshot !== undefined && ask.tab !== undefined
}

export function isDocument(ask: ListedAsk): ask is DocumentAsk {
  return ask.tab.type !== 'terminal'
}

/** Legacy clients give no reason for a close their user asked for. */
export function isUserClose(reason: RuntimeSessionTabCloseReason | undefined): boolean {
  return reason === undefined || reason === 'user'
}
