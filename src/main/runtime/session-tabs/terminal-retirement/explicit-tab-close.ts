import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type {
  ExplicitClosePtyStops,
  OwedPtyIncarnations
} from './explicit-terminal-close-pty-stops'
import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from '../../session-lifecycle/close/mobile-session-tab-close-outcome'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeTerminalClose } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyTabCloseAuthority } from '../../terminal/records/runtime-terminal-state-records'
import { describeMobileSessionTabCloseRefusal } from '../../session-lifecycle/close/mobile-session-tab-close-refusal-message'

export type ExplicitTabCloseHost = {
  closeHostTab(
    worktreeSelector: string,
    tabId: string,
    options: Omit<MobileSessionTabCloseOptions, 'person'>
  ): Promise<MobileSessionTabCloseOutcome>
  getNotifier(): RuntimeNotifier | null
  windowShowsTab(tabId: string): boolean
  tabWorkspaceOf(pty: { worktreeId: string }): string
  getPtyIdsOfTab(worktreeId: string, tabId: string): string[]
  getPtyIdsByTab(worktreeId: string): ReadonlyMap<string, Iterable<string>>
  isTabPinned(worktreeId: string, tabId: string): boolean
  notifyWindowOfPtyClose(pty: { ptyId: string; worktreeId: string }, tabId: string): void
}

type MissingTabStop = {
  handle: string
  worktreeId: string
  tabId: string
  pty: { ptyId: string; worktreeId: string }
  owed: OwedPtyIncarnations
  notifyWindow: boolean
}

/** Closes a tab the caller named, through its host or its window, and stops the terminals main then owes a stop. */
export class ExplicitTabClose {
  constructor(
    private readonly host: ExplicitTabCloseHost,
    private readonly stops: ExplicitClosePtyStops
  ) {}

  /** The host closing its own terminal's tab (its PTY exited or was stopped): the host's write. */
  closeHostTab(
    ...close: Parameters<ExplicitTabCloseHost['closeHostTab']>
  ): Promise<MobileSessionTabCloseOutcome> {
    return this.host.closeHostTab(...close)
  }

  /** Each tab close leaves PTY teardown to main: a close that fails midway still owes the attempted tabs' stops. */
  async closeWorktreeTabs(worktreeId: string, parentTabIds: readonly string[]): Promise<number> {
    if (parentTabIds.length === 0) {
      return 0
    }
    const owed = new Map<string, PtyIncarnationId | null | undefined>()
    const ptyIdsByTab = this.host.getPtyIdsByTab(worktreeId)
    for (const parentTabId of parentTabIds) {
      for (const [ptyId, incarnationId] of this.stops.captureOwed(
        ptyIdsByTab.get(parentTabId) ?? []
      )) {
        owed.set(ptyId, incarnationId)
      }
      try {
        const result = await this.closeHostTab(`id:${worktreeId}`, parentTabId, {
          reason: 'user',
          force: true,
          localPtyTeardownOwnedExternally: true
        })
        if (result.refused) {
          throw new Error(describeMobileSessionTabCloseRefusal(result.refusalReason))
        }
      } catch (error) {
        // Graph-free: the window that held the tabs may be the thing that went away.
        await this.stops.stop([...owed.keys()], '', owed)
        throw error
      }
    }
    return parentTabIds.length
  }

  /** Close a tab through its host, or stop the addressed PTY when the host session already lost the tab (#18191). */
  async closeHostTabOrStopMissing(
    handle: string,
    pty: { ptyId: string; worktreeId: string },
    tabId: string,
    closeAuthority: RuntimePtyTabCloseAuthority
  ): Promise<RuntimeTerminalClose> {
    const worktreeId = this.host.tabWorkspaceOf(pty)
    const owed = this.stops.captureOwed([pty.ptyId])
    try {
      await this.closeHostTab(`id:${worktreeId}`, tabId, {
        reason: 'user',
        expectedPtyCloseAuthority: closeAuthority
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      // Stale authority means the tab is gone only once the window no longer shows it, as closeTerminal requires.
      if (
        msg !== 'tab_not_found' &&
        (msg !== 'terminal_handle_stale' || this.host.windowShowsTab(tabId))
      ) {
        throw error
      }
      const close = await this.stopMissing({
        handle,
        worktreeId,
        tabId,
        pty,
        owed,
        notifyWindow: false
      })
      return { ...close, closeMode: 'tab' }
    }
    return { handle, tabId, closeMode: 'tab', ptyKilled: false }
  }

  /** Close a leaf's tab through its host, stopping its PTY when the tab is already gone (#18191). */
  async closeLeafTabOrStopMissing(
    handle: string,
    leaf: { worktreeId: string; tabId: string; ptyId: string | null },
    hostClose: { close: Omit<RuntimeTerminalClose, 'handle' | 'tabId'> } | null
  ): Promise<RuntimeTerminalClose> {
    const owed = this.stops.captureOwed(leaf.ptyId ? [leaf.ptyId] : [])
    try {
      await this.closeHostTab(`id:${leaf.worktreeId}`, leaf.tabId, { reason: 'user' })
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      if (hostClose || !leaf.ptyId || msg !== 'tab_not_found') {
        throw error
      }
      if (this.host.isTabPinned(leaf.worktreeId, leaf.tabId)) {
        throw new Error('terminal_tab_pinned')
      }
      // The host session lost a tab the window still shows: close it through the window.
      const close = await this.closeWindowTabAndStop(handle, leaf, leaf.ptyId, owed)
      return { ...close, closeMode: 'tab' }
    }
    return { handle, tabId: leaf.tabId, ptyKilled: false, ...hostClose?.close, closeMode: 'tab' }
  }

  /** Close a tab through the window and stop its PTYs; if the window lost it too, stop only the addressed PTY. */
  async closeWindowTabAndStop(
    handle: string,
    leaf: { worktreeId: string; tabId: string },
    ptyId: string,
    earlierOwed: OwedPtyIncarnations = new Map()
  ): Promise<RuntimeTerminalClose> {
    const ptyIdsToKill = this.host.getPtyIdsOfTab(leaf.worktreeId, leaf.tabId)
    const owed = new Map([...this.stops.captureOwed([...ptyIdsToKill, ptyId]), ...earlierOwed])
    try {
      // Resolves without a window tab close when no window is there.
      await this.closeWindowTab(leaf.tabId, leaf.worktreeId)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'tab_not_found') {
        return this.stops.stopOwedThenRethrow(error, leaf, owed, ptyId)
      }
      const pty = { ptyId, worktreeId: leaf.worktreeId }
      return this.stopMissing({
        handle,
        worktreeId: leaf.worktreeId,
        tabId: leaf.tabId,
        pty,
        owed,
        notifyWindow: false
      })
    }
    const stop = await this.stops.stop([...owed.keys()], ptyId, owed)
    return this.stops.describe(handle, leaf.tabId, ptyId, stop)
  }

  /** Close a host tab or settle by stopping the addressed PTY when the tab is already gone (#18191). */
  async closeHostTabAndStop(args: {
    handle: string
    list: string
    tabId: string
    pty: { ptyId: string; worktreeId: string }
    ptyIdsToKill: readonly string[]
    closeOptions: Omit<MobileSessionTabCloseOptions, 'person'>
    acceptStaleAuthority?: boolean
  }): Promise<RuntimeTerminalClose> {
    const owed = this.stops.captureOwed([...new Set([...args.ptyIdsToKill, args.pty.ptyId])])
    try {
      await this.closeHostTab(`id:${args.list}`, args.tabId, args.closeOptions)
    } catch (error) {
      const msg = error instanceof Error ? error.message : null
      if (
        msg === 'tab_not_found' ||
        (args.acceptStaleAuthority && msg === 'terminal_handle_stale')
      ) {
        const notifyWindow =
          !args.acceptStaleAuthority && args.ptyIdsToKill.every((id) => id === args.pty.ptyId)
        return this.stopMissing({
          handle: args.handle,
          worktreeId: args.list,
          tabId: args.tabId,
          pty: args.pty,
          owed,
          notifyWindow
        })
      }
      if (msg !== 'workspace_session_unavailable') {
        return this.stops.stopOwedThenRethrow(
          error,
          { worktreeId: args.list, tabId: args.tabId },
          owed,
          args.pty.ptyId
        )
      }
      this.host.notifyWindowOfPtyClose(args.pty, args.tabId)
    }
    const stop = await this.stops.stop([...owed.keys()], args.pty.ptyId, owed)
    return this.stops.describe(args.handle, args.tabId, args.pty.ptyId, stop)
  }

  /** The window closes its tab of an explicitly closed terminal whose processes main stops itself. */
  closeWindowTab(tabId: string, worktreeId: string): Promise<void> {
    return (
      this.host.getNotifier()?.closeTerminalTab(tabId, worktreeId, {
        localPtyTeardownOwnedExternally: true
      }) ?? Promise.resolve()
    )
  }

  /** When a tab close finds the tab already gone, stop only the addressed PTY and report its real verdict (#18191). */
  private async stopMissing({
    handle,
    worktreeId,
    tabId,
    pty,
    owed,
    notifyWindow
  }: MissingTabStop): Promise<RuntimeTerminalClose> {
    if (this.stops.isReplaced(pty.ptyId, owed)) {
      throw new Error('terminal_handle_stale')
    }
    if (this.host.isTabPinned(worktreeId, tabId)) {
      throw new Error('terminal_tab_pinned')
    }
    const stop = await this.stops.stop([pty.ptyId], pty.ptyId, owed)
    if (notifyWindow) {
      this.host.notifyWindowOfPtyClose(pty, tabId)
    }
    return this.stops.describe(handle, tabId, pty.ptyId, stop)
  }
}
