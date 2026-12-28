import { closeInMainLayout } from '../../session-tabs/layout/main-layout-close-command'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { WorkspaceCreationsDeps } from '../creation/workspace-creations-contract'
import { SetupTabAutoClose } from './setup-tab-auto-close'
import { closeFinishedSetupTab } from './setup-tab-close'

export type RuntimeSetupTabAutoCloseDeps = Pick<
  WorkspaceCreationsDeps,
  | 'mainSurfaces'
  | 'window'
  | 'host'
  | 'records'
  | 'ptyHost'
  | 'sessions'
  | 'output'
  | 'layout'
  | 'tabs'
  | 'tabClose'
  | 'workers'
>

/** Closes a Setup tab whose setup ended with exit 0, in whichever layout owner holds the workspace. */
export class RuntimeSetupTabAutoClose {
  private readonly setupTabAutoClose: SetupTabAutoClose

  constructor(private readonly deps: RuntimeSetupTabAutoCloseDeps) {
    this.setupTabAutoClose = new SetupTabAutoClose({
      isEnabled: () => this.isEnabled(),
      subscribeToData: (ptyId, listener) =>
        this.deps.output.subscribeToTerminalData(ptyId, listener),
      readRecentOutput: (ptyId) => this.deps.output.recentPtyOutputs.read(ptyId),
      hasUserDrivenInput: (ptyId) => this.hasSetupTabUserDrivenInput(ptyId),
      isFreshProcess: (ptyId) =>
        this.deps.records.terminalRunFacts.read(
          ptyId,
          this.deps.records.ptysById.get(ptyId)?.incarnationId
        ).freshSpawn,
      incarnationOf: (ptyId) => this.deps.records.ptysById.get(ptyId)?.incarnationId,
      onUserInput: (listener) => {
        this.deps.records.terminalRunFacts.onInput((ptyId) => listener(ptyId))
      },
      closeSetupTab: (ptyId) => this.closeSetupTabAfterSuccess(ptyId)
    })
  }

  /** A terminal in a workspace whose host handed its Setup token to the renderer may be that Setup. */
  adoptRegisteredPty(ptyId: string, worktreeId: string): void {
    this.setupTabAutoClose.adoptRegisteredPty(ptyId, worktreeId)
  }

  noteSpawnCommitted(ptyId: string): void {
    this.setupTabAutoClose.noteSpawnCommitted(ptyId)
  }

  forgetOnPtyExit(ptyId: string, exitIncarnationId?: string): void {
    const { ptyHost, records } = this.deps
    const candidate = ptyHost.ptyRegistrationClaims.isPending(ptyId)
      ? ptyHost.ptyRegistrationClaims.get(ptyId)?.incarnationId
      : records.ptysById.get(ptyId)?.incarnationId
    // A late exit of a replaced process must not unwatch its successor.
    if (!(exitIncarnationId && candidate && exitIncarnationId !== candidate)) {
      this.setupTabAutoClose.forget(ptyId)
    }
  }

  arm(ptyId: string, completionToken: string, options?: { handle?: string }): void {
    this.setupTabAutoClose.arm(ptyId, completionToken, {
      ...options,
      onSucceeded: (handle) => this.deps.workers.setupTerminals.rememberSucceeded(handle)
    })
  }

  expect(worktreeId: string, completionToken: string): void {
    this.setupTabAutoClose.expect(worktreeId, completionToken)
  }

  isEnabled(): boolean {
    return this.deps.host.store?.getSettings?.()?.autoCloseSetupTerminalOnSuccess === true
  }

  private hasSetupTabUserDrivenInput(ptyId: string): boolean {
    const { terminalRunFacts, ptysById } = this.deps.records
    return (
      terminalRunFacts.read(ptyId, ptysById.get(ptyId)?.incarnationId).firstUserInputAt !== null ||
      terminalRunFacts.readLastDrivingInputAt(ptyId) !== null
    )
  }

  private isSetupTabPinned(worktreeId: string, tabId: string): boolean {
    const { host, sessions } = this.deps
    return sessions.sessionHostIdsOfTab(worktreeId, tabId).some((hostId) =>
      isTerminalTabPinnedInSession(host.store?.getWorkspaceSession?.(hostId), {
        worktreeId,
        tabId
      })
    )
  }

  /** Closes a finished Setup tab if it is single-pane, unpinned and not the workspace's last tab. */
  private closeSetupTabAfterSuccess(ptyId: string): Promise<unknown> {
    const { mainSurfaces, window, records, ptyHost, sessions, layout, tabs, tabClose } = this.deps
    const started = mainSurfaces.started
    const { explicitCloseStops } = tabClose
    // A restarted terminal keeps its PTY id: never close or stop a process that replaced the Setup's.
    const owed = explicitCloseStops.captureOwed([ptyId])
    const isTaken = (): boolean =>
      this.hasSetupTabUserDrivenInput(ptyId) || explicitCloseStops.isReplaced(ptyId, owed)
    return closeFinishedSetupTab(
      {
        locate: (id) => {
          const pty = records.ptysById.get(id)
          const recorded = pty ? records.paneOfPty(pty) : null
          const leafId = parsePaneKey(recorded?.paneKey ?? '')?.leafId
          return pty && recorded?.tabId && leafId
            ? { worktreeId: pty.worktreeId, tabId: recorded.tabId, leafId }
            : null
        },
        isSinglePane: (at) =>
          started
            ? started.panesOfTab(at.tabId).length === 1
            : tabClose.resolveTerminalCloseTarget(at.worktreeId, {
                kind: 'pane',
                tabId: at.tabId,
                leafId: at.leafId
              }) === 'last-pane',
        isPinned: (at) => this.isSetupTabPinned(at.worktreeId, at.tabId),
        countOtherTabs: (at) => {
          // Main-owned layouts (including rooms) and desktop windows re-check remaining surfaces at close time.
          if (started || window.hasAuthoritativeWindow()) {
            return Number.POSITIVE_INFINITY
          }
          tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(at.worktreeId)
          const others = new Set<string>()
          for (const row of tabs.mobileSessionTabsByWorktree.get(at.worktreeId)?.tabs ?? []) {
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
          if (started) {
            await closeInMainLayout(
              {
                panesOfTab: (id) => started.panesOfTab(id),
                applyLayoutCommand: (command) =>
                  layout.applyLayoutCommand(command, {
                    admit: () => !isTaken()
                  }),
                stop: (ptyIds, addressed) => explicitCloseStops.stop(ptyIds, addressed, owed),
                whileClosing: (ptyIds, close) =>
                  ptyHost.closingPtys.hold(explicitCloseStops.captureOwed(ptyIds), close),
                remoteSessionIdOf: (id) =>
                  sessions.getWorkspaceSessionForWorktree(at.worktreeId)?.remoteSessionIdsByTabId?.[
                    id
                  ]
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
          } else if (window.hasAuthoritativeWindow() && window.notifier?.closeTerminalTab) {
            await window.notifier
              .closeTerminalTab(at.tabId, at.worktreeId, { autoCloseSetup: true })
              .catch(keepWhenRefused)
          } else {
            await tabClose.explicitTabClose
              .closeHostTab(`id:${at.worktreeId}`, at.tabId, {
                reason: 'user',
                autoCloseSetup: {
                  isPinned: (tabId) => this.isSetupTabPinned(at.worktreeId, tabId),
                  hasUserDrivenInput: isTaken,
                  leafId: at.leafId,
                  ptyId
                }
              })
              .catch(keepWhenRefused)
          }
        }
      },
      ptyId
    )
  }
}
