// Main-owned starts retain a failed pane with its reason, even when failure preceded layout persistence.
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { storedPaneResumeRecordIn } from '../../session-lifecycle/projection/stored-pane-binding'
import { isHibernationDoneRecord } from '../../../../shared/agent-session/lifecycle/resume/hibernation-done-record'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { PaneStartArgsOf } from './runtime-pane-admission'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  PaneLaunchStatuses,
  PaneResumeOutcomes,
  PaneStartStatuses,
  clearPaneSleeping,
  clearSleepingPanesForLivePty,
  isPaneStartHeld,
  markPaneExited,
  markPaneSleeping,
  paneStartFailure,
  type PaneFactSources,
  type PaneStartFact
} from '../surface/pane-start-statuses'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'
import {
  runLayoutPaneStarts,
  sleepLayoutCommandRun,
  startsPanes
} from '../recovery/layout-command-pane-starts'
import { allocateTerminalPaneIdentity } from '../identity/runtime-terminal-pane-identity'
import { OrcaRuntimeWithCreateTerminal } from './terminal-create'
import { mainOwnsTabLayout } from './main-owned-tab-layout'
import { isLaunchStarting } from './launch-evidence'
import { isHoldingForNewerProtocolDaemon } from '../../../daemon/providers/routing/daemon-newer-protocol-hold'
import { PaneOwnerContentionError } from '../../../ipc/pty/pane/pane-spawn-operation'
import type { TerminalWorkspaceCreationEvidence } from './terminal-workspace-scope'
import {
  startWindowTabWithInputs,
  type WindowTabCreateOptions,
  writeWindowTab,
  type WindowTabStartInputs
} from './window-tab-start-inputs'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

export type FailedStartPane = { tabId: string; leafId: string }

/** Runs `start` under ids drawn up front, so a failure at any step can still name its pane. */
export async function startKeepingFailedPane<T>(
  hinted: { tabId?: string; leafId?: string },
  start: (pane: FailedStartPane) => Promise<T>,
  keep: (pane: FailedStartPane, error: unknown) => Promise<void>
): Promise<T> {
  const { tabId, leafId } = allocateTerminalPaneIdentity(hinted)
  try {
    return await start({ tabId, leafId })
  } catch (error) {
    await keep({ tabId, leafId }, error).catch((keepError: unknown) => {
      console.warn('[terminal] could not keep the pane of a failed start:', keepError)
    })
    throw error
  }
}

export abstract class OrcaRuntimeWithFailedStartPanes extends OrcaRuntimeWithCreateTerminal {
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>

  private readonly paneFactChanged = (key: string): void => this.markPaneLiveTitlesDirty(key)

  /** Main's starts into panes it already holds, published until each binds. */
  protected readonly paneStartStatuses = new PaneStartStatuses(this.paneFactChanged)

  /** The working status a window tab's launch starts with, while its terminal stays bound. */
  protected readonly paneLaunchStatuses = new PaneLaunchStatuses(this.paneFactChanged)

  /** Whether main's start of a pane resumed its agent, published while it stays bound. */
  protected readonly paneResumeOutcomes = new PaneResumeOutcomes(this.paneFactChanged)

  movePaneLaunchFacts(from: string, to: string, ptyId: string | null): void {
    this.paneLaunchStatuses.move(from, to, ptyId)
    this.paneResumeOutcomes.move(from, to, ptyId)
  }

  /** Starts and live pane moves must agree on whether a terminal is still running. */
  protected layoutCommandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    if (command.type === 'sleep') {
      return sleepLayoutCommandRun(command, this.paneStartStatuses, (id) => {
        // An exit already spent its mark; a new one would make startPane drop the session it restores.
        if (this.ptysById.get(id)?.connected) {
          this.markPtyStopRequested(id)
        }
      })
    }
    const movesPane = command.type === 'movePaneToTab'
    if (command.type === 'renameTabs' || (!movesPane && !startsPanes(command))) {
      return undefined
    }
    const { workspace: worktreeId } = command
    return {
      live: {
        // Why unverifiable counts as live: lost contact is never evidence the terminal ended; stop-requested PTYs are already ending (#73893).
        isBindingLive: (paneKey: string, ptyId: string) =>
          !this.isPtyStopRequested(ptyId) &&
          !this.paneStartStatuses.peek(paneKey) &&
          (this.ptysById.get(ptyId)?.connected === true ||
            this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status === 'unverifiable'),
        holdsPaneStart: (workspace, tabId) => this.isRemovingTabWorkspace(workspace, tabId),
        hasLiveStart: (key) => this.paneStarter().hasLiveOrPendingStart(worktreeId, key),
        isStartConsumed: (paneKey: string, ptyId: string | undefined) => {
          const pane = parsePaneKey(paneKey)
          return pane !== null && this.paneStarter().isSpent({ worktreeId, ...pane }, ptyId)
        },
        // Why local only: a remote or SSH terminal may hold output this host never saw.
        retiresBinding: (paneKey: string, ptyId: string) => {
          const pty = this.ptysById.get(ptyId)
          const record = this.getWorkspaceSessionForWorktree(command.workspace)
            ?.sleepingAgentSessionsByPaneKey?.[paneKey]
          return (
            (this.isPtyStopRequested(ptyId) &&
              !this.paneStarter().replacement(command.workspace, paneKey)) ||
            (pty?.connected === true &&
              pty.connectionId === null &&
              !isRemoteRuntimePtyId(ptyId) &&
              pty.lastOutputAt == null &&
              // An in-flight start already bound this pane; a repeat startPane must join it, not restart it.
              this.paneStartStatuses.peek(paneKey)?.status !== 'starting' &&
              record !== undefined &&
              isHibernationDoneRecord(record) &&
              // Main's own launch of that agent, not yet printing, is its resume, not the shell it left.
              !isLaunchStarting(pty, record.agent))
          )
        }
      },
      stopBeforeWrite: (ptyIds) => this.stopLayoutCommandTerminals(command, ptyIds),
      onEffects: (effects) =>
        runLayoutPaneStarts(
          command,
          effects,
          (pane) => this.startLayoutCommandPane(command, pane),
          this.paneStartStatuses
        )
    }
  }

  protected override notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void {
    super.notePtyEndedOnItsOwn(pty)

    this.paneStarter().noteEndedOnItsOwn(pty.ptyId)
  }

  /** The live start facts main lays over each published pane. */
  protected paneFactSources(): PaneFactSources {
    return {
      paneStartFact: (paneKey, binding) => this.paneStartStatuses.get(paneKey, binding),
      paneResumeOutcome: (paneKey, binding) => this.paneResumeOutcomes.get(paneKey, binding),
      paneLaunchStatus: (paneKey, binding) => this.paneLaunchStatuses.get(paneKey, binding)
    }
  }

  protected showRestoredPaneStart(
    paneKey: string,
    start: 'starting' | 'clear' | { failed: unknown }
  ): void {
    if (start === 'clear') {
      this.paneStartStatuses.clear(paneKey)
      return
    }
    this.paneStartStatuses.set(
      paneKey,
      start === 'starting' ? { status: 'starting' } : paneStartFailure(start.failed)
    )
  }

  protected endRestoredPaneStarting(paneKey: string): void {
    if (this.paneStartStatuses.peek(paneKey)?.status === 'starting') {
      this.paneStartStatuses.clear(paneKey)
    }
  }

  protected isRestoredPaneHeld(paneKey: string, boundPtyId: string | undefined): boolean {
    return isPaneStartHeld(
      this.paneStartStatuses,
      paneKey,
      boundPtyId,
      isHoldingForNewerProtocolDaemon()
    )
  }

  protected override isRestoredPaneExited(
    paneKey: string,
    boundPtyId: string | undefined
  ): boolean {
    return this.paneStartStatuses.peekBoundTo(paneKey, boundPtyId)?.status === 'exited'
  }

  protected paneStartStatusArgs: PaneStartArgsOf = (opts) => ({
    startStatus: {
      sink: this.paneStartStatuses,
      keepOnFailure: opts.keepPaneOnStartFailure === true,
      ...(opts.startFailureShown ? { failureShown: opts.startFailureShown } : {}),
      resumeOutcomes: this.paneResumeOutcomes,
      resumesSleepingRecord: opts.resumesSleepingRecord === true
    }
  })

  // Not async: with the switch off this adds no await to every create.
  override createTerminal(
    worktreeSelector?: string,
    opts: TerminalCreateOptions = {},
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<RuntimeTerminalCreate> {
    // Keep main-owned failed panes visible regardless of which start step failed.
    if (opts.keepPaneOnStartFailure && worktreeSelector !== undefined) {
      return startKeepingFailedPane(
        opts,
        (pane) =>
          opts.startFailure
            ? Promise.reject(opts.startFailure)
            : super.createTerminal(worktreeSelector, { ...opts, ...pane }, ...evidence),
        (pane, error) => this.keepFailedStartPane(worktreeSelector, pane, opts, error, ...evidence)
      )
    }
    return super.createTerminal(worktreeSelector, opts, ...evidence)
  }

  /** Start the window's saved first pane under its ids; host_not_owned preserves window starts when the switch is off or main does not own the tab. */
  startWindowTabTerminal(
    // The launch lifecycle runs as main's agent launches do, against the whole service.
    this: OrcaRuntimeService,
    worktreeId: string,
    pane: { tabId: string; leafId: string },
    opts: WindowTabCreateOptions & WindowTabStartInputs
  ): Promise<RuntimeTerminalCreate> {
    if (!mainOwnsTabLayout(this.getWorkspaceSessionHostIdsForTab(worktreeId, pane.tabId))) {
      return Promise.reject(new Error('host_not_owned'))
    }
    const target = { worktreeId, ...pane }
    const draftNotPasted = (draft: { agent: TuiAgent }): void =>
      this.notifier?.startupDraftNotPasted?.({ worktreeId, tabId: pane.tabId, agent: draft.agent })
    const run = (): Promise<RuntimeTerminalCreate> =>
      startWindowTabWithInputs(
        {
          runtime: this,
          store: this.store,
          pasteDraft: (handle, draft) =>
            this.pasteStartupDraftWhenReady(handle, draft, () => draftNotPasted(draft)),
          draftNotPasted
        },
        target,
        opts,
        (createOpts) =>
          // Background: the window already shows the tab, so main reveals nothing.
          this.createTerminal(`id:${worktreeId}`, {
            ...createOpts,
            ...pane,
            presentation: 'background',
            keepPaneOnStartFailure: true,
            // The window's own new tab: a user act, as New Terminal is for a window spawn.
            wslUserAct: true
          })
      )
    const paneKey = `${pane.tabId}:${pane.leafId}`
    const { tabCreate, initialAgentStatus: launchStatus } = opts
    // One start per pane: a view's attach waits for this one, and a later startPane joins it.
    return (
      this.startPaneWith(
        target,
        async () => {
          await writeWindowTab((command) => this.applyLayoutCommand(command), target, tabCreate)
          const created = await run()
          // Shown with the terminal it started, so every view that attaches seeds it, a reload too.
          if (launchStatus && created.ptyId && !created.isReattach) {
            this.paneLaunchStatuses.set(paneKey, launchStatus, { ptyId: created.ptyId })
          }
          return created
        },
        (created) => created.ptyId
      ) ??
      // Another start of the pane runs: the window attaches to that one.
      Promise.reject(new Error('terminal_pane_owner_changed'))
    )
  }

  /** Layout-owner build: what a view's attach finds once any start of the pane settled. */
  async settledPaneForAttach(pane: { worktreeId: string; tabId: string; leafId: string }): Promise<{
    ptyId: string | null | undefined
    consumed: boolean
    /** It keeps a sleep or resume record: with no live terminal, it wakes on view. */
    resumable: boolean
    start: PaneStartFact | null
  }> {
    const found = await this.settledPaneStart(pane)
    const paneKey = `${pane.tabId}:${pane.leafId}`
    const session = this.getWorkspaceSessionForWorktree(pane.worktreeId)
    return {
      ...found,
      resumable: storedPaneResumeRecordIn(session, pane),
      start: this.paneStartStatuses.peekBoundTo(paneKey, found.ptyId ?? undefined)
    }
  }

  /** Layout-owner build: whether an attached view's terminal still runs (it may exit while registering). */
  isAttachedTerminalLive(ptyId: string): boolean {
    return this.ptysById.get(ptyId)?.connected === true
  }

  protected override notePaneExited(paneKey: string, exitCode: number, ptyId: string): void {
    markPaneExited(this.paneStartStatuses, paneKey, exitCode, ptyId)
  }

  protected notePaneSleeping(paneKey: string): void {
    markPaneSleeping(this.paneStartStatuses, paneKey)
  }

  protected clearPaneSleepingStatus(paneKey: string): void {
    clearPaneSleeping(this.paneStartStatuses, paneKey)
  }

  protected onPtyConnectedLive(ptyId: string): void {
    clearSleepingPanesForLivePty(this.paneStartStatuses, ptyId, this.store, LOCAL_EXECUTION_HOST_ID)
  }

  /** Through main's create rules, so a pane the user closed meanwhile is refused, not restored. */
  private async keepFailedStartPane(
    worktreeSelector: string,
    pane: FailedStartPane,
    { title, wslUserAct, startFailureShown }: TerminalCreateOptions,
    error: unknown,
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<void> {
    const shown = startFailureShown ? startFailureShown(error) : error
    // Contention: another owner's terminal runs in the pane and the window attaches to it.
    // Quit: the start was cut short, not failed, and the failure shown is memory only; a tab its
    // start wrote first restores unstarted and starts on view.
    if (error instanceof PaneOwnerContentionError || shown === null || isHostShuttingDown()) {
      return
    }
    // The failed start retains both its captured owner and the same user's act.
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(
      worktreeSelector,
      evidence[0],
      { wslUserAct: wslUserAct === true },
      evidence[1],
      evidence[2]
    )
    const create = { type: 'createTerminalTab' as const, workspace: workspace.id, ...pane }
    const reply = await this.applyLayoutCommand(title ? { ...create, title } : create)
    // `tab_exists`: the start wrote this pane before failing and kept it.
    if (reply.ok || reply.code === 'tab_exists') {
      this.paneStartStatuses.set(`${pane.tabId}:${pane.leafId}`, paneStartFailure(shown))
    }
  }
}
