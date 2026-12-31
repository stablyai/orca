import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { stopAgentPaneWithOptionalCodexAccountPrep } from '../../pty/host-env/codex-restart-runtime'
import { isHostStoppingOrShuttingDown } from '../../host/host-shutdown-state'
import type { MobileTerminals } from '../terminal/launch/mobile-terminals-contract'
import type { PaneRestartWorker } from '../terminal/lifecycle/pane-restart-worker'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { PaneRestartsDeps } from './pane-restarts-contract'
import type { AgentSessionResumeClaim } from './projection/agent-session-resume-claims'
import { trackSuccessor } from './projection/manual-pane-recovery'
import type { PaneRestartAdmission } from './projection/pane-restart-admission'
import type { PaneRestartCommands } from './projection/pane-restart-commands'
import type {
  AgentPaneRestartRefusal,
  AgentPaneRestartResult,
  PaneRestartSession
} from './projection/restart-agent-pane-types'

type ResumeCommand = NonNullable<Awaited<ReturnType<PaneRestartCommands['resolve']>>>
type StopRequest = Parameters<
  typeof stopAgentPaneWithOptionalCodexAccountPrep<AgentPaneRestartRefusal>
>[0]
type PaneStarter = ReturnType<PaneRestartsDeps['restoredPanes']['paneStarter']>
type ReplacementCreateOptions = NonNullable<
  Parameters<MobileTerminals['createRuntimeOwnedMobileSessionTerminal']>[3]
>
type Followup = { prompt: string; accepted: PromiseWithResolvers<boolean> }

/** One restart of one pane: the process it replaces, the conversation and worker it holds, and how far it got. */
export class PaneRestartAttempt {
  readonly paneKey: string
  worker: PaneRestartWorker | undefined
  successor: ReturnType<typeof trackSuccessor> | undefined
  stopped = false
  /** The new terminal's create reached its host, so its agent may run even when the create fails. */
  dispatched = false
  committed = false
  replacement: string | undefined

  private incarnation: string | null | undefined
  private claim: AgentSessionResumeClaim | null = null
  private finishReplacement: ((id?: string) => void) | undefined

  constructor(
    private readonly deps: Pick<
      PaneRestartsDeps,
      'records' | 'ptyHost' | 'restoredPanes' | 'resume' | 'recovery'
    >,
    private readonly admission: PaneRestartAdmission,
    private readonly pane: Extract<ReturnType<PaneRestartAdmission['inspect']>, { ok: true }>,
    private readonly session: PaneRestartSession,
    private readonly beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) {
    this.paneKey = makePaneKey(pane.paneRef.tabId, pane.paneRef.leafId)
  }

  /** The conversation the new terminal resumes; null starts the agent afresh. */
  private get resumed() {
    const { agent, providerSession } = this.session
    return providerSession ? { agent, providerSession } : null
  }

  captureProcess(): void {
    const { pty } = this.pane
    const { agent, providerSession, manualMove, alreadyAtRest } = this.session
    this.incarnation = this.deps.records.ptysById.get(pty.ptyId)?.incarnationId
    if (alreadyAtRest) {
      this.worker =
        this.session.worker ??
        this.deps.recovery().capturePaneRestartWorker({
          pty,
          paneKey: this.paneKey,
          agent,
          session: providerSession
        })
    } else if (manualMove) {
      this.worker = this.session.worker
    }
  }

  /** Held from before the live-pane check, so no other resume can start this conversation while it
   *  runs or in the gap after the stop. A fresh start has no conversation to hold. */
  claimConversation(): boolean {
    const { resumed } = this
    if (!resumed) {
      return true
    }
    this.claim = this.deps.resume.agentSessionResumeClaims.claim(
      resumed,
      this.paneKey,
      undefined,
      !!this.session.manualMove,
      this.session.manualMove ? this.pane.pty.ptyId : undefined
    )
    return this.claim !== null
  }

  settleFailure(dispatched: boolean, error?: unknown): void {
    this.claim?.settleFailure(dispatched, error)
  }

  refuse(reason: AgentPaneRestartRefusal): AgentPaneRestartResult {
    this.settleFailure(false)
    return { ok: false, reason }
  }

  isLiveElsewhere(): Promise<boolean> {
    const { resumed } = this
    return resumed
      ? this.deps.resume.providerSessionHolders
          .isLiveInAnotherPane(resumed, this.paneKey)
          .catch(() => true)
      : Promise.resolve(false)
  }

  /** The terminal a manual move created. */
  created() {
    return this.successor?.created()
  }

  followSuccessor(): void {
    const { records } = this.deps
    this.successor = trackSuccessor(
      this.session,
      this.paneKey,
      this.pane.pty.worktreeId,
      (ptyId) => {
        const live = records.ptysById.get(ptyId)
        return live && records.paneOfPty(live).paneKey === this.paneKey ? live : undefined
      }
    )
  }

  stopRequest(command: ResumeCommand, starter: PaneStarter): StopRequest {
    const { pty, paneRef, ptyController } = this.pane
    const { agent, providerSession, manualMove, useSelectedAccount, pinDestination } = this.session
    return {
      ptyController,
      useCodexAccountPrep: Boolean((pinDestination || useSelectedAccount) && agent === 'codex'),
      intentionalPtyStops: this.deps.records.intentionalPtyStops,
      pty,
      tabId: paneRef.tabId,
      leafId: paneRef.leafId,
      paneKey: this.paneKey,
      providerSession,
      command: command.command,
      launchEnv: command.env,
      worker: this.worker,
      onHold: this.session.onHold,
      manual: manualMove,
      pinDestination,
      checkBeforeStop: () => this.refusalBeforeStop(),
      claimReplacement: () => {
        this.finishReplacement = starter.claimReplacement(paneRef, pty.ptyId)
        return !!this.finishReplacement
      }
    }
  }

  private refusalBeforeStop(): AgentPaneRestartRefusal | null {
    const { records, ptyHost, restoredPanes } = this.deps
    const { pty, paneRef, ptyController } = this.pane
    const { agent, manualMove, pinDestination } = this.session
    if (isHostStoppingOrShuttingDown() || ptyHost.ptyController !== ptyController) {
      return 'busy'
    }
    const current = records.ptysById.get(pty.ptyId)
    if (
      !current?.connected ||
      ptyHost.isPtyStopRequested(pty.ptyId) ||
      current.incarnationId !== this.incarnation ||
      records.paneOfPty(current).paneKey !== this.paneKey
    ) {
      return this.session.onHold ? 'superseded' : 'not_local'
    }
    const requiresPrep = pinDestination || (manualMove && agent === 'codex')
    if (requiresPrep && !ptyController.prepareCodexAccountRestart) {
      return 'restart_unavailable'
    }
    if (manualMove && !restoredPanes.isRestoredPaneBoundTo(paneRef, pty.ptyId)) {
      return 'saved_layout_differs'
    }
    return (
      this.admission.refusalBeforeStop(current) ??
      manualMove?.beforeStop() ??
      (this.beforeStop(current) ? null : 'busy')
    )
  }

  stopRefused(reason: AgentPaneRestartRefusal): AgentPaneRestartResult {
    if (this.session.manualMove && reason === 'busy') {
      return this.refuse(
        this.worker?.eligible() ? 'account_preparation_failed' : 'worker_unavailable'
      )
    }
    return { ok: false, reason }
  }

  assertMayCreate(): void {
    if (this.session.manualMove?.current() === false) {
      throw new Error('pane_restart_superseded')
    }
    try {
      this.worker?.assertCreate()
    } catch (error) {
      this.session.onHold?.('superseded')
      throw error
    }
  }

  /** The prompt the new terminal continues with, unless a manual move finds nothing was interrupted. */
  followup(keptOldAccount: boolean | undefined): Followup | undefined {
    const { manualMove, followupPrompt } = this.session
    const needsNoPrompt = manualMove ? !manualMove.busy : keptOldAccount
    return needsNoPrompt || !followupPrompt
      ? undefined
      : { prompt: followupPrompt, accepted: Promise.withResolvers<boolean>() }
  }

  createOptions(
    command: ResumeCommand,
    historySeed: ReplacementCreateOptions['historySeed'],
    followup: Followup | undefined
  ): ReplacementCreateOptions {
    const { tabId, leafId } = this.pane.paneRef
    const { resumed, successor } = this
    return {
      manualStart: successor && {
        assertManualResume: () => this.assertMayCreate(),
        onPtySpawnCommitted: () => {
          this.committed = true
        }
      },
      command: command.command,
      env: command.env,
      startupCommandDelivery: command.startupCommandDelivery,
      ...(followup && { startupFollowup: this.startupFollowup(followup) }),
      launchConfig: command.launchConfig,
      launchAgent: command.launchAgent,
      launchRuntime: command.launchRuntime,
      ...(resumed ? { resumeProviderSession: resumed.providerSession } : {}),
      spawnIntent: 'user-resume',
      presentation: 'background',
      identity: { tabId, leafId },
      ...(historySeed ? { historySeed } : {}),
      reopensPane: true,
      onPtySpawnDispatched: () => this.noteDispatched(),
      onPtyCreated: (ptyId, created) => this.noteCreated(ptyId, created)
    }
  }

  private startupFollowup({
    prompt,
    accepted
  }: Followup): NonNullable<ReplacementCreateOptions['startupFollowup']> {
    const { session, successor, worker } = this
    return {
      agent: session.agent,
      prompt,
      beforePaste: session.followupBeforePaste,
      onHold: session.onHold,
      workerBound: successor?.ready.promise ?? worker?.workerBound,
      ...(successor && { manualContinuation: session.manualMove }),
      assertBeforePromptWrite: () => {
        successor?.assertCurrent()
        session.assertBeforeFollowup?.()
        try {
          worker?.assertPrompt()
        } catch (error) {
          session.onHold?.('superseded')
          throw error
        }
      },
      onSettled: accepted.resolve
    }
  }

  private noteDispatched(): void {
    if (this.session.sameAccount?.() === false) {
      this.session.onHold?.('superseded')
      throw new Error('pane_restart_account_changed')
    }
    this.assertMayCreate()
    this.dispatched = true
  }

  private noteCreated(ptyId: string, created: RuntimeTerminalCreate): void {
    this.claim?.bind(ptyId)
    this.successor?.note(created)
    this.worker?.noteCreated(ptyId, created)
  }

  isRunning(ptyId: string): boolean {
    const { records, ptyHost } = this.deps
    return !!records.ptysById.get(ptyId)?.connected && !ptyHost.isPtyStopRequested(ptyId)
  }

  /** A manual move that never stopped the old agent leaves its saved record as it was. */
  leftOldAgentRunning(): boolean {
    const { manualMove } = this.session
    return (
      !!manualMove &&
      !this.stopped &&
      (!manualMove.stopBegan ||
        this.deps.restoredPanes.ptyStillLive(this.pane.pty.ptyId, this.incarnation))
    )
  }

  shouldReopen(restorable: boolean): boolean {
    return restorable && this.stopped && !this.dispatched && !isHostStoppingOrShuttingDown()
  }

  finishWorker(): void {
    this.worker?.finish(this.stopped, this.replacement, this.session.sameAccount)
  }

  announceSuccessor(): void {
    this.successor?.ready.resolve(this.replacement ? (this.worker?.workerBound ?? true) : false)
  }

  releasePane(): void {
    const { pty } = this.pane
    const survivor = !this.stopped && pty.connected ? pty.ptyId : undefined
    this.finishReplacement?.(this.replacement ?? survivor)
  }
}
