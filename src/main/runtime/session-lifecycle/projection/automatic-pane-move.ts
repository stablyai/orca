import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
import { AutomaticPaneHolderStore } from './automatic-pane-holders'

export type AutomaticPaneMoveDeps = {
  paneRestartDispatchId?: (paneKey: string) => string | null | undefined
  capturePaneRestartWorker?: OrcaRuntimeWithRestartAgentPaneInPlace['capturePaneRestartWorker']
  isSwitchingEnabled: () => boolean
  continuesAfterUsageLimit?: () => boolean
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  restartAgentPaneInPlace: (
    ...args: Required<Parameters<OrcaRuntimeWithRestartAgentPaneInPlace['restartAgentPaneInPlace']>>
  ) => ReturnType<OrcaRuntimeWithRestartAgentPaneInPlace['restartAgentPaneInPlace']>
}

export type AutomaticPaneMoveResult =
  | { moved: true; ptyId?: string; followupAccepted?: Promise<boolean> }
  | { moved: false; reason: string }

type MoveOptions = {
  selected?: boolean
  worker?: PaneRestartWorker
  target?: string | null
  deadline?: number
  now?: () => number
  isCurrent?: () => boolean
  canContinue?: () => boolean
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export const TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS = 90_000

type Provider = AutomaticSwitchProvider
export class AutomaticPaneMover {
  readonly holders = new AutomaticPaneHolderStore()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  get phaseOf() {
    return this.deps.phaseOf
  }

  get paneRestartDispatchId() {
    return this.deps.paneRestartDispatchId
  }

  get capturePaneRestartWorker() {
    return this.deps.capturePaneRestartWorker
  }

  clearHolderSnapshots = (provider?: Provider) => this.holders.clear(provider)

  notePtyExited = (ptyId: string) => this.holders.notePtyExited(ptyId)

  async movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: MoveOptions
  ): Promise<AutomaticPaneMoveResult> {
    const now = options?.now ?? Date.now
    const worker = options?.worker ?? this.capturePaneRestartWorker?.(pane)
    const move = this.move(provider, terminal, pane, now, worker, options)
    if (options?.deadline === undefined) {
      return move
    }
    const result = await awaitWithinDeadline(move, options.deadline, now)
    if (!result.ok) {
      // Once stopping, the in-place hold's expiry bounds the restart.
      if (worker?.stopStarted && (await worker.workerBound)) {
        return move
      }
      return { moved: false, reason: 'timeout' }
    }
    return result.value
  }

  private async move(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    now: () => number,
    worker: PaneRestartWorker | undefined,
    options?: MoveOptions
  ): Promise<AutomaticPaneMoveResult> {
    const deadline = options?.deadline
    try {
      const target = options?.target !== undefined ? options.target : terminal.hostAccount()
      if (options?.isCurrent && !options.isCurrent()) {
        return { moved: false, reason: 'superseded' }
      }
      const enabled = () => options?.selected || this.deps.isSwitchingEnabled()
      if (!enabled()) {
        this.holders.clear(provider)
        return { moved: false, reason: 'disabled' }
      }
      if (!terminal.resumes || pane.cannotFollow || (options?.selected && !pane.session?.id)) {
        return { moved: false, reason: 'cannot_follow' }
      }
      // A pinned workspace's pane restarts on its own account, so a switch never moves it.
      if (workspaceRunsOwnAccount(provider, pane.pty)) {
        return { moved: false, reason: 'workspace_pinned' }
      }
      const account = terminal.paneAccount(pane)
      if (
        account === undefined ||
        account === target ||
        !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      ) {
        return { moved: false, reason: 'not_eligible' }
      }
      const refusal = this.deps.restartRefusalBeforeStop(pane.pty)
      if (refusal !== null) {
        return { moved: false, reason: refusal }
      }
      if (pane.session && (await this.holders.isShared(provider, terminal, pane, target))) {
        return { moved: false, reason: 'shared_session' }
      }
      const revision = terminal.accountRevision?.()
      const sameAccount = () =>
        terminal.accountRevision?.() === revision && terminal.hostAccount() === target
      // The workspace may be pinned while the move waits, so its stop rechecks the pin.
      const canMoveNow = () =>
        enabled() &&
        terminal.resumes &&
        sameAccount() &&
        !workspaceRunsOwnAccount(provider, pane.pty) &&
        options?.isCurrent?.() !== false &&
        (deadline === undefined || now() < deadline) &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const followupPrompt =
        options?.selected || this.deps.continuesAfterUsageLimit?.() === true
          ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          : undefined
      if (!canMoveNow()) {
        return { moved: false, reason: 'superseded' }
      }
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        {
          agent: pane.agent,
          providerSession: pane.session,
          worker,
          alreadyAtRest: true,
          useSelectedAccount: true,
          sameAccount,
          ...(followupPrompt && {
            followupPrompt,
            assertBeforeFollowup: () => {
              if (
                (!worker?.dispatched && deadline !== undefined && now() >= deadline) ||
                options?.canContinue?.() === false ||
                !enabled() ||
                !sameAccount()
              ) {
                throw new Error('startup_followup_expired')
              }
            },
            ...(terminal.continueBeforePaste && {
              followupBeforePaste: (ptyId) => terminal.continueBeforePaste!(pane, ptyId)
            })
          })
        },
        async () => {
          if (!canMoveNow()) {
            return false
          }
          const check = Promise.resolve(terminal.paneStillMoves?.(pane) ?? true)
          if (deadline === undefined) {
            return await check
          }
          const result = await awaitWithinDeadline(check, deadline, now)
          return result.ok && result.value
        },
        canMoveNow
      )
      if (!result.ok || result.keptOldAccount) {
        return { moved: false, reason: result.ok ? 'kept_old_account' : result.reason }
      }
      this.noteRestarted(provider, terminal, pane, result.ptyId, sameAccount() ? target : undefined)
      return { moved: true, ptyId: result.ptyId, followupAccepted: result.followupAccepted }
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
      return { moved: false, reason: 'error' }
    }
  }

  noteRestarted(
    provider: Provider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    ptyId: string,
    launchAccount: string | null | undefined
  ) {
    if (launchAccount !== undefined || provider === 'claude') {
      terminal.noteRestarted?.(ptyId, launchAccount, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
    }
    this.holders.noteRestarted(
      provider,
      pane.pty.ptyId,
      ptyId,
      pane.paneKey,
      pane.session?.id ?? null
    )
  }
}
