import { OrcaRuntimeWithRelayHostNotices } from '../../construction/orca-runtime-relay-host-notices'
import type { CompletedProgramOutput } from '../../../../shared/terminal/pty/launch/terminal-completed-output'
import { UNVERIFIED_PROCESS_EXIT_CODE } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { PtyProgramLaunch } from '../../../../shared/terminal/pty/launch/pty-program-launch'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostScope
} from '../../../../shared/execution-host/execution-host'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { exactPtyProgram } from '../../../providers/pty/exact-pty-program'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { OrcaRuntimeWithRegisterPty } from '../lifecycle/pty-registration'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { CompletedProgramPanes, type ProgramPane } from './completed-program-panes'

export type ProgramPaneStart = ProgramPane & {
  title: string
  targetGroupId?: string
  focused: boolean
  /** The program and its whole prepared environment; the host adds only the pane's identity. */
  program: PtyProgramLaunch
  env: Record<string, string>
  envToDelete: string[]
  signal?: AbortSignal
}

/** Host-owned panes that run one exact program and keep its final screen after it exits. */
export abstract class OrcaRuntimeWithProgramPanes extends OrcaRuntimeWithRelayHostNotices {
  private completedProgramPanes: CompletedProgramPanes | null = null

  private programPanes(): CompletedProgramPanes {
    this.completedProgramPanes ??= new CompletedProgramPanes({
      holdModelThroughExit: (ptyId) => this.holdHeadlessTerminalThroughExit(ptyId),
      observeExit: (ptyId, onExit) => {
        this.programPaneExitObservers.set(ptyId, onExit)
        return () => {
          if (this.programPaneExitObservers.get(ptyId) === onExit) {
            this.programPaneExitObservers.delete(ptyId)
          }
        }
      },
      readModel: async (ptyId, scrollbackRows) => {
        const s = await this.serializeHeadlessTerminalBuffer(ptyId, {
          scrollbackRows,
          includeEmpty: true,
          heldForExit: true
        })
        return s
          ? {
              data: (s.scrollbackAnsi ?? '') + s.data,
              cols: s.cols,
              rows: s.rows,
              truncated: s.truncated
            }
          : null
      },
      paneExists: (pane) => this.programPaneOpen(pane)
    })
    return this.completedProgramPanes
  }

  /** Starts a program in a fresh local pane; an exit before the create replies still yields that
   *  pane with its final screen. Host-internal: no RPC or window action reaches it. */
  async startProgramPane(
    input: ProgramPaneStart
  ): Promise<{ tabId: string; incarnationId: string | null }> {
    const program = await exactPtyProgram(input.program)
    input.signal?.throwIfAborted()
    const panes = this.programPanes()
    panes.track(input)
    try {
      const created = await this.createTerminal(`id:${input.worktreeId}`, {
        program,
        env: input.env,
        envToDelete: input.envToDelete,
        signal: input.signal,
        title: input.title,
        tabId: input.tabId,
        leafId: input.leafId,
        sessionId: input.ptyId,
        isNewSession: true,
        viewMode: 'terminal',
        presentation: input.focused ? 'focused' : 'background',
        ...(input.targetGroupId ? { targetGroupId: input.targetGroupId } : {})
      })
      const started = {
        tabId: created.tabId ?? input.tabId,
        incarnationId: created.incarnationId ?? null
      }
      panes.commit(input.ptyId, started)
      this.reconcileEarlyProgramExit(input.ptyId, created)
      return started
    } catch (error) {
      panes.abandon(input.ptyId)
      throw error
    }
  }

  /** The exit an early-dead program's reply reported, when no exit event reached this runtime. */
  private reconcileEarlyProgramExit(ptyId: string, created: RuntimeTerminalCreate): void {
    const incarnationId = created.incarnationId ?? undefined
    if (created.completedProgram && !this.isCompletedProgramPane(ptyId, incarnationId)) {
      const { exitCode, exitCause } = created.completedProgram
      void this.onPtyExit(ptyId, exitCode ?? UNVERIFIED_PROCESS_EXIT_CODE, incarnationId, {
        cause: exitCause,
        providerExitObserved: true
      })
    }
  }

  /** After an app restart the daemon still reports a live program session; its pane stays one. */
  protected override adoptProgramPane(session: PtyProcessInfo, worktreeId: string): void {
    const pane = session.paneKey ? parsePaneKey(session.paneKey) : null
    if (!pane || !session.incarnationId) {
      return
    }
    const adopted = this.programPanes().adopt(
      { worktreeId, tabId: pane.tabId, leafId: pane.leafId, ptyId: session.id },
      session.incarnationId
    )
    if (adopted) {
      this.mainDaemonAttachments.ensure(session.id)
    }
  }

  private programPaneOpen(pane: ProgramPane): boolean {
    const { worktreeId, tabId, leafId, ptyId } = pane
    if (this.ptysById.get(ptyId)?.connected === true) {
      return true
    }
    const bound = this.leaves.get(this.getLeafKey(tabId, leafId))?.ptyId
    if (bound !== undefined && bound !== null && bound !== ptyId) {
      return false
    }
    const windowTabs = this.getWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree?.[worktreeId]
    const phoneTabs = this.mobileSessionTabsByWorktree.get(worktreeId)?.tabs
    return (
      windowTabs?.some((tab) => tab.id === tabId) === true ||
      phoneTabs?.some((tab) => tab.type === 'terminal' && tab.parentTabId === tabId) === true
    )
  }

  override registerPty(...args: Parameters<OrcaRuntimeWithRegisterPty['registerPty']>): void {
    super.registerPty(...args)
    const [ptyId, , , binding] = args
    if (binding) {
      this.completedProgramPanes?.retirePane(
        binding.tabId,
        binding.leafId,
        ptyId,
        binding.incarnationId
      )
    }
  }

  protected override retireClosedCoordinatorPanes(
    worktreeId: string,
    tabId: string,
    leafIds: readonly string[]
  ): void {
    super.retireClosedCoordinatorPanes(worktreeId, tabId, leafIds)
    for (const leafId of leafIds) {
      this.completedProgramPanes?.retirePane(tabId, leafId)
    }
  }

  protected retireProgramPanesAfterLayout(
    command: WindowLayoutCommand,
    reply: LayoutApplyReply
  ): void {
    const panes = this.completedProgramPanes
    if (!panes || !reply.ok) {
      return
    }
    if (command.type === 'closePane') {
      panes.retirePane(command.tabId, command.leafId)
    } else if (command.type === 'closeTabs') {
      for (const tabId of reply.result.closed ?? []) {
        panes.retireTab(tabId)
      }
    }
  }

  protected override retireProgramPaneForRestart(tabId: string, leafId: string): void {
    this.completedProgramPanes?.retirePane(tabId, leafId)
  }

  override retireProgramPanesForRemovedWorktree(
    worktreeId: string,
    hostId?: ExecutionHostScope
  ): void {
    if (
      hostId !== ALL_EXECUTION_HOSTS_SCOPE &&
      parseExecutionHostId(hostId ?? LOCAL_EXECUTION_HOST_ID)?.kind !== 'local'
    ) {
      return
    }
    for (const ptyId of this.completedProgramPanes?.retireWorktree(worktreeId) ?? []) {
      if (this.ptysById.get(ptyId)?.connected === false) {
        this.dropDisconnectedPtyRecord(ptyId)
      }
    }
  }

  protected override listProgramPaneWorktreeIds(): readonly string[] {
    return this.completedProgramPanes?.worktreeIds() ?? []
  }

  /** The completed pane stays addressable after its live terminal bindings are gone. */
  protected override isCompletedProgramPane(ptyId: string, incarnationId?: string): boolean {
    return this.completedProgramPanes?.hasExited(ptyId, incarnationId) === true
  }

  protected override completedProgramPtyForPane(tabId: string, leafId: string): string | undefined {
    const ptyId = this.completedProgramPanes?.ptyForPane(tabId, leafId)
    return ptyId && this.isCompletedProgramPane(ptyId) ? ptyId : undefined
  }

  private completedProgramForHandle(handle: string): { ptyId: string } | null {
    const ptyId = this.handles.get(handle)?.ptyId
    return ptyId && this.handleByPtyId.get(ptyId) === handle && this.isCompletedProgramPane(ptyId)
      ? { ptyId }
      : null
  }

  override resolveLeafForHandle(handle: string): { ptyId: string | null } | null {
    return this.completedProgramForHandle(handle) ?? super.resolveLeafForHandle(handle)
  }

  override resolveLiveLeafForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): { ptyId: string | null } | null {
    return this.completedProgramForHandle(handle) ?? super.resolveLiveLeafForHandle(handle, context)
  }

  /** A desktop attach to a finished program pane gets its kept screen instead of a live PTY. */
  async completedProgramPaneForAttach(args: {
    worktreeId?: string
    tabId?: string
    leafId?: string
    sessionId?: string
  }): Promise<{ id: string; completedProgramOutput: CompletedProgramOutput } | null> {
    const id =
      args.tabId && args.leafId
        ? this.completedProgramPtyForPane(args.tabId, args.leafId)
        : args.sessionId
    if (
      !id ||
      !this.isCompletedProgramPane(id) ||
      (args.worktreeId && this.ptysById.get(id)?.worktreeId !== args.worktreeId)
    ) {
      return null
    }
    const output = await this.settledCompletedProgramOutput(id)
    return output ? { id, completedProgramOutput: output } : null
  }

  programPaneHasExited(ptyId: string, incarnationId?: string): boolean {
    return this.isCompletedProgramPane(ptyId, incarnationId)
  }

  /** A finished program pane's last screen and exit code, waiting for a capture underway. */
  async settledCompletedProgramOutput(ptyId: string): Promise<CompletedProgramOutput | null> {
    return (await this.completedProgramPanes?.settledCompletedOutput(ptyId)) ?? null
  }

  // A finished program pane registers so its pane and phone tab exist; its exit is replayed after.
  protected override assertCreatedPtyRegistrationAllowed(result: PtySpawnResult): void {
    if (!result.programCompleted && !this.isCompletedProgramPane(result.id, result.incarnationId)) {
      super.assertCreatedPtyRegistrationAllowed(result)
    }
  }

  protected override keepsPaneAfterExit(ptyId: string): boolean {
    return this.completedProgramPanes?.ownsPane(ptyId) === true
  }
}
