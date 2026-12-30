import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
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
    private readonly deps: Pick<SessionTabClosingDeps, 'records' | 'tabs' | 'tabEdits'>,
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

  /** Also settles the close on what was typed there, so a later key is refused, not lost. */
  holdsExpectedTerminal({ worktreeId, options, snapshot, tab }: ListedAsk): boolean {
    const { sessionRowTerminals } = this.deps.tabEdits
    const { expectedTerminalHandle } = options
    return (
      expectedTerminalHandle === undefined ||
      (tab.type === 'terminal' &&
        snapshot.tabs.some(
          (row) =>
            row.type === 'terminal' &&
            row.parentTabId === tab.parentTabId &&
            sessionRowTerminals.handleOf(worktreeId, row) === expectedTerminalHandle
        ) &&
        this.claimsClose(expectedTerminalHandle, options.expectedTyped))
    )
  }

  private claimsClose(handle: string, typed: number | undefined): boolean {
    const { records } = this.deps
    const ptyId = typed === undefined ? null : records.resolveLiveLeafForHandle(handle)?.ptyId
    return !ptyId || typed === undefined || records.terminalRunFacts.claimClose(ptyId, typed)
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
