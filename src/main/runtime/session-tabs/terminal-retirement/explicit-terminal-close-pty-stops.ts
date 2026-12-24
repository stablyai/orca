import { IMMEDIATE_KILL_REPLY_BUDGET_MS } from '../../../daemon/sessions/immediate-kill-reply-budget'
import { HOST_STATE_PERSON } from '../../../bots/team-share/teammate-rules'
import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from '../../session-lifecycle/close/mobile-session-tab-close-outcome'
import { OrcaRuntimeWithWaitForMobileTerminalSurface } from '../../terminal/view/mobile-terminal-surface'

import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import { describeMobileSessionTabCloseRefusal } from '../../session-lifecycle/close/mobile-session-tab-close-refusal-message'
import { isTerminalTabPinnedInSession } from './paired-host-terminal-close'

// Include immediate-kill and follow-up inventory budgets; agent exit hooks can delay verification.
const EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS = IMMEDIATE_KILL_REPLY_BUDGET_MS + 2_000

/** How an explicit close's stop of its addressed PTY ended. */
export type ExplicitCloseStop = { stopped: boolean }

/** Incarnation each PTY id named when the close was asked; undefined means it had no record yet. */
export type OwedPtyIncarnations = ReadonlyMap<string, PtyIncarnationId | null | undefined>

export const NO_STOP: ExplicitCloseStop = { stopped: false }

// Unknown to known is the same process registering its incarnation, as registration treats it.
function isSuccessor(
  expected: PtyIncarnationId | null | undefined,
  current: PtyIncarnationId | null | undefined
): boolean {
  return expected != null && current != null && current !== expected
}

export abstract class OrcaRuntimeWithExplicitCloseTabPtyStops extends OrcaRuntimeWithWaitForMobileTerminalSurface {
  /** The host closing its own terminal's tab (its PTY exited or was stopped): the host's write. */
  protected closeHostTerminalTab(
    worktreeSelector: string,
    tabId: string,
    options: Omit<MobileSessionTabCloseOptions, 'person'>
  ): Promise<MobileSessionTabCloseOutcome> {
    return this.closeMobileSessionTab(worktreeSelector, tabId, {
      person: HOST_STATE_PERSON,
      ...options
    })
  }

  /** Captured before asking the window, so a failed close never stops a successor reusing a PTY id. */
  protected captureOwedPtyStops(ptyIds: Iterable<string>): OwedPtyIncarnations {
    return new Map([...ptyIds].map((ptyId) => [ptyId, this.ptysById.get(ptyId)?.incarnationId]))
  }

  protected describeTerminalClose(
    handle: string,
    tabId: string,
    ptyId: string | null,
    stop: ExplicitCloseStop
  ): RuntimeTerminalClose {
    const close: RuntimeTerminalClose = { handle, tabId, ptyKilled: stop.stopped }
    if (stop.stopped || !ptyId) {
      return close
    }
    const verdict = this.getPtyLivenessVerdict(ptyId)
    if (verdict?.status === 'unverifiable') {
      return { ...close, ptyStopVerdict: 'unverifiable', ptyStopReason: verdict.reason }
    }
    if (verdict?.status === 'live') {
      return { ...close, ptyStopVerdict: 'live' }
    }
    return close
  }

  protected isTabPinnedInAnySession(worktreeId: string, tabId: string): boolean {
    return this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId).some((hostId) =>
      isTerminalTabPinnedInSession(this.store?.getWorkspaceSession?.(hostId), { worktreeId, tabId })
    )
  }

  /** Main owns these PTYs once it asked the window to close their tab; only a pinned tab may keep them running. */
  protected async stopOwedPtysThenRethrow(
    error: unknown,
    target: { worktreeId: string; tabId: string },
    owed: OwedPtyIncarnations,
    addressedPtyId: string
  ): Promise<never> {
    const refused = error instanceof Error && error.message === 'terminal_tab_pinned'
    if (!refused && !this.isTabPinnedInAnySession(target.worktreeId, target.tabId)) {
      await this.stopExplicitlyClosedTabPtys([...owed.keys()], addressedPtyId, owed)
    }
    throw error
  }

  /** Each tab close leaves PTY teardown to main: a close that fails midway still owes the attempted tabs' stops. */
  protected async closeWorktreeTabsOwingPtyStops(
    worktreeId: string,
    parentTabIds: readonly string[]
  ): Promise<number> {
    if (parentTabIds.length === 0) {
      return 0
    }
    const owed = new Map<string, PtyIncarnationId | null | undefined>()
    const ptyIdsByTab = this.terminalTabPtys.byTab(worktreeId)
    for (const parentTabId of parentTabIds) {
      for (const [ptyId, incarnationId] of this.captureOwedPtyStops(
        ptyIdsByTab.get(parentTabId) ?? []
      )) {
        owed.set(ptyId, incarnationId)
      }
      try {
        const result = await this.closeHostTerminalTab(`id:${worktreeId}`, parentTabId, {
          reason: 'user',
          force: true,
          localPtyTeardownOwnedExternally: true
        })
        if (result.refused) {
          throw new Error(describeMobileSessionTabCloseRefusal(result.refusalReason))
        }
      } catch (error) {
        // Graph-free: the window that held the tabs may be the thing that went away.
        await this.stopExplicitlyClosedTabPtys([...owed.keys()], '', owed)
        throw error
      }
    }
    return parentTabIds.length
  }

  protected async stopExplicitlyClosedTabPtys(
    ptyIds: readonly string[],
    addressedPtyId: string,
    owedIncarnations?: OwedPtyIncarnations
  ): Promise<ExplicitCloseStop> {
    let addressedPtyStop = NO_STOP
    const deadlineMs = Date.now() + EXPLICIT_TERMINAL_CLOSE_STOP_TIMEOUT_MS
    for (const ptyId of ptyIds) {
      const expectedIncarnationId = owedIncarnations?.has(ptyId)
        ? owedIncarnations.get(ptyId)
        : this.ptysById.get(ptyId)?.incarnationId
      // A successor reusing this id is not what the close asked to stop.
      if (isSuccessor(expectedIncarnationId, this.ptysById.get(ptyId)?.incarnationId)) {
        continue
      }
      this.markPtyStopRequested(ptyId, 'operator')
      let stopped = false
      if (this.ptyController?.stopAndWait) {
        try {
          stopped = await this.ptyController.stopAndWait(ptyId, { deadlineMs })
        } catch (error) {
          this.markPtyLivenessUnverifiable(ptyId, errorMessage(error))
        }
        // Preserve an observed exit when a broader inventory check could not finish.
        if (
          !stopped &&
          expectedIncarnationId &&
          this.ptysById.get(ptyId)?.incarnationId === expectedIncarnationId &&
          this.getPtyLivenessVerdict(ptyId)?.status === 'exited'
        ) {
          stopped = true
        }
        if (!stopped) {
          const verdict = this.getPtyLivenessVerdict(ptyId)
          const providerAlreadyRetiredPty =
            verdict?.status === 'unverifiable' &&
            verdict.reason === SSH_PROVIDER_UNREGISTERED_REASON
          const replaced = isSuccessor(
            expectedIncarnationId,
            this.ptysById.get(ptyId)?.incarnationId
          )
          if (!providerAlreadyRetiredPty && !replaced) {
            this.ptyController.kill(ptyId)
            if (!verdict || verdict.status === 'live') {
              this.markPtyLivenessUnverifiable(
                ptyId,
                'a follow-up stop was issued but its outcome could not be verified'
              )
            }
          }
        }
      } else {
        stopped = this.ptyController?.kill(ptyId) ?? false
      }
      if (ptyId === addressedPtyId) {
        addressedPtyStop = { stopped }
      }
    }
    return addressedPtyStop
  }

  /** When a tab close finds the tab already gone, stop only the addressed PTY and report its real verdict (#18191). */
  protected async stopMissingTabPty(
    handle: string,
    worktreeId: string,
    tabId: string,
    pty: { ptyId: string; worktreeId: string },
    owed: OwedPtyIncarnations,
    notifyWindow: boolean
  ): Promise<RuntimeTerminalClose> {
    if (isSuccessor(owed.get(pty.ptyId), this.ptysById.get(pty.ptyId)?.incarnationId)) {
      throw new Error('terminal_handle_stale')
    }
    if (this.isTabPinnedInAnySession(worktreeId, tabId)) {
      throw new Error('terminal_tab_pinned')
    }
    const stop = await this.stopExplicitlyClosedTabPtys([pty.ptyId], pty.ptyId, owed)
    if (notifyWindow) {
      this.notifyRendererOfHeadlessTerminalClose(pty, tabId)
    }
    return this.describeTerminalClose(handle, tabId, pty.ptyId, stop)
  }

  /** Close a tab through its host, or stop the addressed PTY when the host session already lost the tab (#18191). */
  protected async closeHostTabOrStopMissing(
    handle: string,
    pty: { ptyId: string; worktreeId: string },
    tabId: string,
    closeAuthority: RuntimePtyTabCloseAuthority
  ): Promise<RuntimeTerminalClose> {
    const worktreeId = this.tabWorkspaceOf(pty)
    const owed = this.captureOwedPtyStops([pty.ptyId])
    try {
      await this.closeHostTerminalTab(`id:${worktreeId}`, tabId, {
        reason: 'user',
        expectedPtyCloseAuthority: closeAuthority
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      // Stale authority means the tab is gone only once the window no longer shows it, as closeTerminal requires.
      if (msg !== 'tab_not_found' && (msg !== 'terminal_handle_stale' || this.tabs.has(tabId))) {
        throw error
      }
      const close = await this.stopMissingTabPty(handle, worktreeId, tabId, pty, owed, false)
      return { ...close, closeMode: 'tab' }
    }
    return { handle, tabId, closeMode: 'tab', ptyKilled: false }
  }

  /** Close a leaf's tab through its host, stopping its PTY when the tab is already gone (#18191). */
  protected async closeLeafTabOrStopMissingPty(
    handle: string,
    leaf: { worktreeId: string; tabId: string; ptyId: string | null },
    hostClose: { close: Omit<RuntimeTerminalClose, 'handle' | 'tabId'> } | null
  ): Promise<RuntimeTerminalClose> {
    const owed = this.captureOwedPtyStops(leaf.ptyId ? [leaf.ptyId] : [])
    try {
      await this.closeHostTerminalTab(`id:${leaf.worktreeId}`, leaf.tabId, { reason: 'user' })
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      if (hostClose || !leaf.ptyId || msg !== 'tab_not_found') {
        throw error
      }
      if (this.isTabPinnedInAnySession(leaf.worktreeId, leaf.tabId)) {
        throw new Error('terminal_tab_pinned')
      }
      // The host session lost a tab the window still shows: close it through the window.
      const close = await this.closeWindowTabAndStopItsPtys(handle, leaf, leaf.ptyId, owed)
      return { ...close, closeMode: 'tab' }
    }
    return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close, closeMode: 'tab' }
  }

  /** Close a tab through the window and stop its PTYs; if the window lost it too, stop only the addressed PTY. */
  protected async closeWindowTabAndStopItsPtys(
    handle: string,
    leaf: { worktreeId: string; tabId: string },
    ptyId: string,
    earlierOwed: OwedPtyIncarnations = new Map()
  ): Promise<RuntimeTerminalClose> {
    const ptyIdsToKill = this.terminalTabPtys.ofTab(leaf.worktreeId, leaf.tabId)
    const owed = new Map([...this.captureOwedPtyStops(ptyIdsToKill), ...earlierOwed])
    try {
      // Resolves without a window tab close when the notifier cannot close tabs.
      await this.closeWindowTabStoppedByMain(leaf.tabId, leaf.worktreeId)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'tab_not_found') {
        return this.stopOwedPtysThenRethrow(error, leaf, owed, ptyId)
      }
      const pty = { ptyId, worktreeId: leaf.worktreeId }
      return this.stopMissingTabPty(handle, leaf.worktreeId, leaf.tabId, pty, owed, false)
    }
    const stop = await this.stopExplicitlyClosedTabPtys(ptyIdsToKill, ptyId, owed)
    if (!this.notifier?.closeTerminalTab) {
      this.notifier?.closeTerminal(leaf.tabId, leaf.worktreeId)
    }
    return this.describeTerminalClose(handle, leaf.tabId, ptyId, stop)
  }

  /** Close a host tab or settle by stopping the addressed PTY when the tab is already gone (#18191). */
  protected async closeHostTabAndStopPtys(args: {
    handle: string
    list: string
    tabId: string
    pty: { ptyId: string; worktreeId: string }
    ptyIdsToKill: readonly string[]
    closeOptions: Omit<MobileSessionTabCloseOptions, 'person'>
    acceptStaleAuthority?: boolean
  }): Promise<RuntimeTerminalClose> {
    const owed = this.captureOwedPtyStops([...new Set([...args.ptyIdsToKill, args.pty.ptyId])])
    try {
      await this.closeHostTerminalTab(`id:${args.list}`, args.tabId, args.closeOptions)
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      if (
        msg === 'tab_not_found' ||
        (args.acceptStaleAuthority && msg === 'terminal_handle_stale')
      ) {
        const notifyWindow =
          !args.acceptStaleAuthority && args.ptyIdsToKill.every((id) => id === args.pty.ptyId)
        return this.stopMissingTabPty(
          args.handle,
          args.list,
          args.tabId,
          args.pty,
          owed,
          notifyWindow
        )
      }
      if (msg !== 'workspace_session_unavailable') {
        return this.stopOwedPtysThenRethrow(
          error,
          { worktreeId: args.list, tabId: args.tabId },
          owed,
          args.pty.ptyId
        )
      }
      this.notifyRendererOfHeadlessTerminalClose(args.pty, args.tabId)
    }
    const stop = await this.stopExplicitlyClosedTabPtys(args.ptyIdsToKill, args.pty.ptyId, owed)
    return this.describeTerminalClose(args.handle, args.tabId, args.pty.ptyId, stop)
  }

  /** The window closes its tab of an explicitly closed terminal whose processes main stops itself. */
  protected closeWindowTabStoppedByMain(tabId: string, worktreeId: string): Promise<void> {
    return (
      this.notifier?.closeTerminalTab?.(tabId, worktreeId, {
        localPtyTeardownOwnedExternally: true
      }) ?? Promise.resolve()
    )
  }
}
