import { OrcaRuntimeWithClosedTabReopen } from '../../session-tabs/reopen/closed-tab-reopen-runtime'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { closeInMainLayout } from '../../session-tabs/layout/main-layout-close-command'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { takeSetupCompletionToken } from '../../../../shared/agent-launch/startup/setup-completion-marker'
import { SetupTabAutoClose } from './setup-tab-auto-close'
import { closeFinishedSetupTab } from './setup-tab-close'

/** Closes a Setup tab whose setup ended with exit 0, in whichever layout owner holds the workspace. */
export abstract class OrcaRuntimeWithSetupTabAutoClose extends OrcaRuntimeWithClosedTabReopen {
  protected readonly setupTabAutoClose = new SetupTabAutoClose({
    isEnabled: () => this.isSetupTabAutoCloseEnabled(),
    subscribeToData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
    readRecentOutput: (ptyId) => this.recentPtyOutputById.get(ptyId)?.read(),
    hasUserDrivenInput: (ptyId) =>
      this.terminalRunFacts.read(ptyId, this.ptysById.get(ptyId)?.incarnationId)
        .firstUserInputAt !== null || this.terminalRunFacts.readLastDrivingInputAt(ptyId) !== null,
    closeSetupTab: (ptyId) => this.closeSetupTabAfterSuccess(ptyId)
  })

  /** A token in the env says this terminal runs an observed Setup; strip it so the shell never sees it. */
  override async createTerminal(
    ...args: Parameters<OrcaRuntimeWithClosedTabReopen['createTerminal']>
  ): ReturnType<OrcaRuntimeWithClosedTabReopen['createTerminal']> {
    const [selector, opts, ...evidence] = args
    const taken = takeSetupCompletionToken(opts?.env)
    if (!taken.token) {
      return super.createTerminal(...args)
    }
    const terminal = await super.createTerminal(selector, { ...opts, env: taken.env }, ...evidence)
    if (terminal.ptyId) {
      this.armSetupTabAutoClose(terminal.ptyId, taken.token)
    }
    return terminal
  }

  override onPtyExit(
    ...args: Parameters<OrcaRuntimeWithClosedTabReopen['onPtyExit']>
  ): ReturnType<OrcaRuntimeWithClosedTabReopen['onPtyExit']> {
    this.setupTabAutoClose.forget(args[0])
    return super.onPtyExit(...args)
  }

  armSetupTabAutoClose(
    ptyId: string,
    completionToken: string,
    options?: { deferToWaiter?: boolean }
  ): void {
    this.setupTabAutoClose.arm(ptyId, completionToken, options)
  }

  isSetupTabAutoCloseEnabled(): boolean {
    return this.store?.getSettings?.()?.autoCloseSetupTerminalOnSuccess === true
  }

  /** Closes a finished Setup tab if it is single-pane, unpinned and not the workspace's last tab. */
  private closeSetupTabAfterSuccess(ptyId: string): Promise<unknown> {
    const mainSurfaces = startedMainTerminalSurfaces(this)
    return closeFinishedSetupTab(
      {
        locate: (id) => {
          const pty = this.ptysById.get(id)
          const recorded = pty ? this.paneOfPty(pty) : null
          const leafId = parsePaneKey(recorded?.paneKey ?? '')?.leafId
          return pty && recorded?.tabId && leafId
            ? { worktreeId: pty.worktreeId, tabId: recorded.tabId, leafId }
            : null
        },
        isSinglePane: (at) =>
          mainSurfaces
            ? mainSurfaces.panesOfTab(at.tabId).length === 1
            : this.resolveTerminalCloseTarget(at.worktreeId, {
                kind: 'pane',
                tabId: at.tabId,
                leafId: at.leafId
              }) === 'last-pane',
        isPinned: (at) => this.isTabPinnedInAnySession(at.worktreeId, at.tabId),
        countOtherTabs: (at) => {
          // A window shows its own tabs and re-checks them before closing.
          if (!mainSurfaces && this.hasAuthoritativeWindow()) {
            return Number.POSITIVE_INFINITY
          }
          this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(at.worktreeId)
          const others = new Set<string>()
          for (const row of this.mobileSessionTabsByWorktree.get(at.worktreeId)?.tabs ?? []) {
            const surfaceId = row.type === 'terminal' ? row.parentTabId : row.id
            if (surfaceId !== at.tabId) {
              others.add(surfaceId)
            }
          }
          return others.size
        },
        close: async (at) => {
          if (mainSurfaces) {
            await closeInMainLayout(
              {
                panesOfTab: (id) => mainSurfaces.panesOfTab(id),
                applyLayoutCommand: (command) => this.applyLayoutCommand(command),
                stop: (ptyIds, addressed) => this.stopExplicitlyClosedTabPtys(ptyIds, addressed),
                remoteSessionIdOf: (id) =>
                  this.getWorkspaceSessionForWorktree(at.worktreeId)?.remoteSessionIdsByTabId?.[id]
              },
              {
                ...at,
                wholeTab: true,
                stopEnded: true,
                // Not 'user': Cmd+Shift+T must not offer a tab nobody closed.
                recordClose: 'cleanup'
              }
            )
          } else if (this.hasAuthoritativeWindow() && this.notifier?.closeTerminalTab) {
            await this.notifier
              .closeTerminalTab(at.tabId, at.worktreeId, { autoCloseSetup: true })
              // The window keeps a tab it finds pinned, split or alone.
              .catch((error: unknown) => {
                if (!(error instanceof Error) || error.message !== 'setup_tab_kept') {
                  throw error
                }
              })
          } else {
            await this.closeHostTerminalTab(`id:${at.worktreeId}`, at.tabId, { reason: 'user' })
          }
        }
      },
      ptyId
    )
  }
}
