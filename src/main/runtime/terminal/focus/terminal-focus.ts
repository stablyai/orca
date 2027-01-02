import type { RuntimeTerminalFocus } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type {
  RuntimeTerminalReveal,
  TerminalPaneRevealOptions,
  TerminalRevealTarget
} from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { copyLaunchConfig } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../surface/pty-pane-query'
import type { TerminalHandleLeaf, TerminalHandlePty } from '../identity/terminal-handle-records'
import { TerminalFocusNavigationCoalescer } from './terminal-focus-navigation-coalescer'

export type TerminalFocusHost = {
  getLivePtyForHandle(handle: string): TerminalHandlePty | null
  /** Throws when the handle no longer names a pane. */
  getLiveLeafForHandle(handle: string): TerminalHandleLeaf
  assertGraphReady(): void
  paneOfPty: PtyPaneOf
  /** The workspace whose tab list holds the terminal. */
  tabWorkspaceOf(pty: RuntimePtyWorktreeRecord): string
  titleOf(pty: RuntimePtyWorktreeRecord): string | null
  getNotifier(): Pick<
    RuntimeNotifier,
    'focusTerminal' | 'revealTerminalPane' | 'revealTerminalSession'
  > | null
}

/** Moves the host's window to a terminal, or says where it is when nothing moves. */
export class TerminalFocus {
  // Concurrent focus requests share one host reveal; the latest pane wins.
  private readonly navigations = new TerminalFocusNavigationCoalescer<RuntimeTerminalFocus>()

  constructor(private readonly host: TerminalFocusHost) {}

  async focus(
    handle: string,
    options: { navigateHost?: boolean } = {}
  ): Promise<RuntimeTerminalFocus> {
    const navigateHost = options.navigateHost !== false
    const livePtyIdentity = (): RuntimeTerminalFocus => {
      const live = this.host.getLivePtyForHandle(handle)
      if (!live?.pty.connected) {
        throw new Error('terminal_exited')
      }
      return {
        handle,
        tabId: this.host.paneOfPty(live.pty).tabId ?? live.record.tabId,
        worktreeId: live.pty.worktreeId,
        navigated: false
      }
    }
    const liveLeafIdentity = (): RuntimeTerminalFocus => {
      this.host.assertGraphReady()
      const { leaf: current } = this.host.getLiveLeafForHandle(handle)
      return {
        handle,
        tabId: current.tabId,
        worktreeId: current.worktreeId,
        navigated: false
      }
    }

    const pty = this.host.getLivePtyForHandle(handle)
    if (pty) {
      if (!pty.pty.connected) {
        throw new Error('terminal_exited')
      }
      if (!navigateHost || !this.host.getNotifier()) {
        return {
          handle,
          tabId: this.host.paneOfPty(pty.pty).tabId ?? pty.record.tabId,
          worktreeId: pty.pty.worktreeId,
          navigated: false
        }
      }
      // Coalesce concurrent host navigations: only the latest full reveal claims navigated.
      return this.navigations.run({
        key: handle,
        resolveSuperseded: (completed) =>
          completed ? { ...completed, navigated: false } : livePtyIdentity(),
        run: async (ctx) => {
          const live = this.host.getLivePtyForHandle(handle)
          if (!live?.pty.connected) {
            throw new Error('terminal_exited')
          }
          if (!ctx.isCurrent()) {
            return {
              handle,
              tabId: this.host.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          const notifier = this.host.getNotifier()
          if (!notifier) {
            return {
              handle,
              tabId: this.host.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          const recorded = this.host.paneOfPty(live.pty)
          const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
          const revealed = await notifier.revealTerminalSession(
            this.host.tabWorkspaceOf(live.pty),
            {
              ptyId: live.pty.ptyId,
              title: this.host.titleOf(live.pty),
              ...(live.pty.launchConfig
                ? { launchConfig: copyLaunchConfig(live.pty.launchConfig) }
                : {}),
              ...(live.pty.launchToken ? { launchToken: live.pty.launchToken } : {}),
              ...(live.pty.launchAgent ? { launchAgent: live.pty.launchAgent } : {}),
              ...(recorded.tabId !== null ? { tabId: recorded.tabId } : {}),
              ...(parsedPaneKey ? { leafId: parsedPaneKey.leafId } : {})
            }
          )
          // A notifier that answers nothing is not a confirmed reveal, as with focusTerminal.
          if (!revealed || !ctx.isCurrent() || this.host.getNotifier() !== notifier) {
            return {
              handle,
              tabId: revealed?.tabId ?? this.host.paneOfPty(live.pty).tabId ?? live.record.tabId,
              worktreeId: live.pty.worktreeId,
              navigated: false
            }
          }
          return {
            handle,
            tabId: revealed.tabId,
            worktreeId: live.pty.worktreeId,
            navigated: true
          }
        }
      })
    }
    this.host.assertGraphReady()
    const { leaf } = this.host.getLiveLeafForHandle(handle)
    if (!navigateHost) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    if (!this.host.getNotifier()) {
      return {
        handle,
        tabId: leaf.tabId,
        worktreeId: leaf.worktreeId,
        navigated: false
      }
    }
    return this.navigations.run({
      key: handle,
      resolveSuperseded: (completed) =>
        completed ? { ...completed, navigated: false } : liveLeafIdentity(),
      run: async (ctx) => {
        this.host.assertGraphReady()
        const { leaf: liveLeaf } = this.host.getLiveLeafForHandle(handle)
        if (!ctx.isCurrent()) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        const notifier = this.host.getNotifier()
        if (!notifier) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        // Only a send the window took counts; a refused one, or a notifier that reports nothing,
        // is not a navigation, as with activateWorktree.
        const sent = notifier.focusTerminal(liveLeaf.tabId, liveLeaf.worktreeId, liveLeaf.leafId)
        if (sent !== true || !ctx.isCurrent() || this.host.getNotifier() !== notifier) {
          return {
            handle,
            tabId: liveLeaf.tabId,
            worktreeId: liveLeaf.worktreeId,
            navigated: false
          }
        }
        return {
          handle,
          tabId: liveLeaf.tabId,
          worktreeId: liveLeaf.worktreeId,
          navigated: true
        }
      }
    })
  }

  async revealPane(
    target: TerminalRevealTarget,
    options?: TerminalPaneRevealOptions
  ): Promise<RuntimeTerminalReveal> {
    const notifier = this.host.getNotifier()
    if (!notifier) {
      throw new Error('renderer_unavailable')
    }
    const navigated = options
      ? await notifier.revealTerminalPane(target, options)
      : await notifier.revealTerminalPane(target)
    return { ...target, navigated }
  }
}
