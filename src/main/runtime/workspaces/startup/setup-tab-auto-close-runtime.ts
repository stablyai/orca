import { OrcaRuntimeWithClosedTabReopen } from '../../session-tabs/reopen/closed-tab-reopen-runtime'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../../terminal/layout/runtime-layout-apply'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { closeInMainLayout } from '../../session-tabs/layout/main-layout-close-command'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { SetupTabAutoClose } from './setup-tab-auto-close'
import { closeFinishedSetupTab } from './setup-tab-close'

/** Closes a Setup tab whose setup ended with exit 0, in whichever layout owner holds the workspace. */
export abstract class OrcaRuntimeWithSetupTabAutoClose extends OrcaRuntimeWithClosedTabReopen {
  abstract override applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit' | 'visibility'>
  ): Promise<LayoutApplyReply>

  protected readonly setupTabAutoClose = new SetupTabAutoClose({
    isEnabled: () => this.isSetupTabAutoCloseEnabled(),
    subscribeToData: (ptyId, listener) => this.subscribeToTerminalData(ptyId, listener),
    readRecentOutput: (ptyId) => this.recentPtyOutputById.get(ptyId)?.read(),
    hasUserDrivenInput: (ptyId) => this.hasSetupTabUserDrivenInput(ptyId),
    isFreshProcess: (ptyId) =>
      this.terminalRunFacts.read(ptyId, this.ptysById.get(ptyId)?.incarnationId).freshSpawn,
    onUserInput: (listener) => {
      this.terminalRunFacts.onInput((ptyId) => listener(ptyId))
    },
    closeSetupTab: (ptyId) => this.closeSetupTabAfterSuccess(ptyId)
  })

  /** A terminal in a workspace whose host handed its Setup token to the renderer may be that Setup. */
  override registerPty(...args: Parameters<OrcaRuntimeWithClosedTabReopen['registerPty']>): void {
    super.registerPty(...args)
    this.setupTabAutoClose.adoptRegisteredPty(args[0], args[1])
  }

  override noteTerminalSpawnCommit(
    ...args: Parameters<OrcaRuntimeWithClosedTabReopen['noteTerminalSpawnCommit']>
  ): void {
    super.noteTerminalSpawnCommit(...args)
    this.setupTabAutoClose.noteSpawnCommitted(args[0].id)
  }

  override onPtyExit(
    ...args: Parameters<OrcaRuntimeWithClosedTabReopen['onPtyExit']>
  ): ReturnType<OrcaRuntimeWithClosedTabReopen['onPtyExit']> {
    const [ptyId, , exitIncarnationId] = args
    const candidate = this.pendingPtyRegistrationIncarnations.has(ptyId)
      ? this.pendingPtyRegistrationIncarnations.get(ptyId)?.incarnationId
      : this.ptysById.get(ptyId)?.incarnationId
    // A late exit of a replaced process must not unwatch its successor.
    if (!(exitIncarnationId && candidate && exitIncarnationId !== candidate)) {
      this.setupTabAutoClose.forget(ptyId)
    }
    return super.onPtyExit(...args)
  }

  armSetupTabAutoClose(
    ptyId: string,
    completionToken: string,
    options?: { handle?: string }
  ): void {
    this.setupTabAutoClose.arm(ptyId, completionToken, {
      ...options,
      onSucceeded: (handle) => this.rememberSucceededSetup(handle)
    })
  }

  expectSetupTabAutoClose(worktreeId: string, completionToken: string): void {
    this.setupTabAutoClose.expect(worktreeId, completionToken)
  }

  isSetupTabAutoCloseEnabled(): boolean {
    return this.store?.getSettings?.()?.autoCloseSetupTerminalOnSuccess === true
  }

  private hasSetupTabUserDrivenInput(ptyId: string): boolean {
    return (
      this.terminalRunFacts.read(ptyId, this.ptysById.get(ptyId)?.incarnationId)
        .firstUserInputAt !== null || this.terminalRunFacts.readLastDrivingInputAt(ptyId) !== null
    )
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
          // Main-owned layouts (including rooms) and desktop windows re-check remaining surfaces at close time.
          if (mainSurfaces || this.hasAuthoritativeWindow()) {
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
          const keepWhenRefused = (error: unknown): void => {
            // The layout commit or the window re-checks pinned, split and last-tab at the moment of closing.
            const code = error instanceof Error ? error.message : ''
            if (code !== 'setup_tab_kept' && code !== 'terminal_tab_pinned') {
              throw error
            }
          }
          if (mainSurfaces) {
            await closeInMainLayout(
              {
                panesOfTab: (id) => mainSurfaces.panesOfTab(id),
                applyLayoutCommand: (command) =>
                  this.applyLayoutCommand(command, {
                    admit: () => !this.hasSetupTabUserDrivenInput(ptyId)
                  }),
                stop: (ptyIds, addressed) => this.stopExplicitlyClosedTabPtys(ptyIds, addressed),
                remoteSessionIdOf: (id) =>
                  this.getWorkspaceSessionForWorktree(at.worktreeId)?.remoteSessionIdsByTabId?.[id]
              },
              {
                ...at,
                wholeTab: true,
                stopEnded: true,
                autoCloseSetup: true,
                // Not 'user': Cmd+Shift+T must not offer a tab nobody closed.
                recordClose: 'cleanup'
              }
            ).catch(keepWhenRefused)
          } else if (this.hasAuthoritativeWindow() && this.notifier?.closeTerminalTab) {
            await this.notifier
              .closeTerminalTab(at.tabId, at.worktreeId, { autoCloseSetup: true })
              .catch(keepWhenRefused)
          } else {
            await this.closeHostTerminalTab(`id:${at.worktreeId}`, at.tabId, {
              reason: 'user',
              autoCloseSetup: {
                isPinned: (tabId) => this.isTabPinnedInAnySession(at.worktreeId, tabId),
                hasUserDrivenInput: () => this.hasSetupTabUserDrivenInput(ptyId),
                leafId: at.leafId,
                ptyId
              }
            }).catch(keepWhenRefused)
          }
        }
      },
      ptyId
    )
  }
}
