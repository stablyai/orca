// Main-owned starts retain a failed pane with its reason, even when failure preceded layout persistence.
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { storedPaneResumeRecordIn } from '../../session-lifecycle/projection/stored-pane-binding'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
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
  isPaneStartHeld,
  markPaneSleeping,
  paneStartFailure,
  type PaneFactSources,
  type PaneStartFact
} from '../surface/pane-start-statuses'
import type { LayoutCommandRunOptions, WindowLayoutCommand } from '../layout/runtime-layout-apply'
import {
  runLayoutPaneStarts,
  sleepLayoutCommandRun,
  startsPanes,
  stopReplacedTerminals
} from '../recovery/layout-command-pane-starts'
import { allocateTerminalPaneIdentity } from '../identity/runtime-terminal-pane-identity'
import { OrcaRuntimeWithCreateTerminal } from './terminal-create'
import { mainOwnsTabLayout } from './main-owned-tab-layout'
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

  /** Switch point: main's starts into panes it already holds, published until each binds. */
  protected readonly paneStartStatuses = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new PaneStartStatuses((paneKey) => this.markPaneLiveTitlesDirty(paneKey))
    : null

  /** Switch point: the working status a window tab's launch starts with, while its terminal stays bound. */
  protected readonly paneLaunchStatuses = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new PaneLaunchStatuses((paneKey) => this.markPaneLiveTitlesDirty(paneKey))
    : null

  /** Switch point: whether main's start of a pane resumed its agent, published while it stays bound. */
  protected readonly paneResumeOutcomes = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new PaneResumeOutcomes((paneKey) => this.markPaneLiveTitlesDirty(paneKey))
    : null

  /**
   * Layout-owner build: main's side of a client's startPane, wake or restartPane, its live start
   * statuses in and its effects out. Undefined for any other command, and with the switch off.
   */
  protected layoutCommandRun(command: WindowLayoutCommand): LayoutCommandRunOptions | undefined {
    const sleepRun = sleepLayoutCommandRun(command, this.paneStartStatuses)
    if (sleepRun) {
      return sleepRun
    }
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || command.type === 'renameTabs' || !startsPanes(command)) {
      return undefined
    }
    const { workspace } = command
    return {
      live: {
        // Why unverifiable counts as live: lost contact is never evidence the terminal ended.
        isBindingLive: (paneKey: string, ptyId: string) =>
          (this.ptysById.get(ptyId)?.connected === true ||
            this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status === 'unverifiable') &&
          !this.paneStartStatuses?.peek(paneKey),
        isStartConsumed: (paneKey: string, ptyId: string | undefined) => {
          const pane = parsePaneKey(paneKey)
          return (
            pane !== null && this.paneStarter().isSpent({ worktreeId: workspace, ...pane }, ptyId)
          )
        },
        // Why local only: a remote or SSH terminal may hold output this host never saw.
        retiresBinding: (paneKey: string, ptyId: string) => {
          const pty = this.ptysById.get(ptyId)
          const record =
            this.getWorkspaceSessionForWorktree(workspace)?.sleepingAgentSessionsByPaneKey?.[
              paneKey
            ]
          return (
            pty?.connected === true &&
            pty.connectionId === null &&
            !isRemoteRuntimePtyId(ptyId) &&
            pty.lastOutputAt == null &&
            record !== undefined &&
            isHibernationDoneRecord(record)
          )
        }
      },
      stopBeforeWrite: (ptyIds) =>
        stopReplacedTerminals(ptyIds, (ptyId) => {
          this.forgetRestoredPaneStart(ptyId)
          // 'replaced': a late exit must leave the pane for the start that replaces this terminal.
          const settleStop = this.intentionalPtyStops.mark(
            ptyId,
            'replaced',
            this.ptysById.get(ptyId)?.incarnationId ?? null
          )
          const killed = this.ptyController?.kill(ptyId) ?? false
          settleStop(killed)
          return killed
        }),
      onEffects: (effects) =>
        runLayoutPaneStarts({ type: command.type, workspace }, effects, (pane) =>
          this.ensureRestoredPaneStarted(pane, { byLayoutCommand: true })
        )
    }
  }

  protected override notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void {
    super.notePtyEndedOnItsOwn(pty)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      this.paneStarter().noteEndedOnItsOwn(pty.ptyId)
    }
  }

  /** The live start facts main lays over each published pane. */
  protected paneFactSources(): PaneFactSources {
    return {
      paneStartFact: (paneKey, binding) => this.paneStartStatuses?.get(paneKey, binding) ?? null,
      paneResumeOutcome: (paneKey, binding) =>
        this.paneResumeOutcomes?.get(paneKey, binding) ?? null,
      paneLaunchStatus: (paneKey, binding) => this.paneLaunchStatuses?.get(paneKey, binding) ?? null
    }
  }

  protected showRestoredPaneStart(paneKey: string, start: 'starting' | { failed: unknown }): void {
    this.paneStartStatuses?.set(
      paneKey,
      start === 'starting' ? { status: 'starting' } : paneStartFailure(start.failed)
    )
  }

  protected endRestoredPaneStarting(paneKey: string): void {
    if (this.paneStartStatuses?.peek(paneKey)?.status === 'starting') {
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

  protected paneStartStatusArgs: PaneStartArgsOf = (opts) => {
    const sink = this.paneStartStatuses
    return sink
      ? {
          startStatus: {
            sink,
            keepOnFailure: opts.keepPaneOnStartFailure === true,
            ...(opts.startFailureShown ? { failureShown: opts.startFailureShown } : {}),
            resumeOutcomes: this.paneResumeOutcomes ?? undefined,
            resumesSleepingRecord: opts.resumesSleepingRecord === true
          }
        }
      : {}
  }

  // Not async: with the switch off this adds no await to every create.
  override createTerminal(
    worktreeSelector?: string,
    opts: TerminalCreateOptions = {},
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<RuntimeTerminalCreate> {
    // Keep main-owned failed panes visible regardless of which start step failed.
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      opts.keepPaneOnStartFailure &&
      worktreeSelector !== undefined
    ) {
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
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      !mainOwnsTabLayout(this.getWorkspaceSessionHostIdsForTab(worktreeId, pane.tabId))
    ) {
      return Promise.reject(new Error('host_not_owned'))
    }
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
        { worktreeId, ...pane },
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
    const { tabCreate } = opts
    const launchStatus = opts.initialAgentStatus
    // One start per pane: a view's attach waits for this one, and a later startPane joins it.
    return (
      this.startPaneWith(
        { worktreeId, ...pane },
        async () => {
          await writeWindowTab(
            (command) => this.applyLayoutCommand(command),
            { worktreeId, ...pane },
            tabCreate
          )
          const created = await run()
          // Shown with the terminal it started, so every view that attaches seeds it, a reload too.
          if (launchStatus && created.ptyId && !created.isReattach) {
            this.paneLaunchStatuses?.set(paneKey, launchStatus, { ptyId: created.ptyId })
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
    return {
      ...found,
      resumable: storedPaneResumeRecordIn(
        this.getWorkspaceSessionForWorktree(pane.worktreeId),
        pane
      ),
      start: this.paneStartStatuses?.peek(`${pane.tabId}:${pane.leafId}`) ?? null
    }
  }

  /** Layout-owner build: whether an attached view's terminal still runs (it may exit while registering). */
  isAttachedTerminalLive(ptyId: string): boolean {
    return this.ptysById.get(ptyId)?.connected === true
  }

  protected notePaneSleeping(paneKey: string): void {
    markPaneSleeping(this.paneStartStatuses, paneKey)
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
      this.paneStartStatuses?.set(`${pane.tabId}:${pane.leafId}`, paneStartFailure(shown))
    }
  }
}
