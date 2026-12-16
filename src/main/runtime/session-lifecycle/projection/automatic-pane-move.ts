import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type {
  AgentPaneRestartResult,
  OrcaRuntimeWithRestartAgentPaneInPlace
} from './restart-agent-pane-in-place'
import { AutomaticPaneHolderStore } from './automatic-pane-holders'

export type AutomaticPaneMoveDeps = {
  isSwitchingEnabled: () => boolean
  continuesAfterUsageLimit?: () => boolean
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  restartAgentPaneInPlace: (
    ptyId: string,
    session: Parameters<OrcaRuntimeWithRestartAgentPaneInPlace['restartAgentPaneInPlace']>[1],
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
  now?: () => number
}

export type AutomaticPaneMoveResult =
  | { moved: true; ptyId?: string; followupAccepted?: Promise<boolean> }
  | { moved: false; reason: string }

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export const TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS = 90_000

/** Moves one usage-limited local terminal pane onto the host's eligible current account. */
export class AutomaticPaneMover {
  private readonly holders = new AutomaticPaneHolderStore()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  clearHolderSnapshots(provider?: AutomaticSwitchProvider): void {
    this.holders.clear(provider)
  }

  notePtyExited(ptyId: string): void {
    this.holders.notePtyExited(ptyId)
  }

  /** Moves one already-idle limited pane onto the host's current eligible account. */
  async movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: {
      target?: string | null
      deadline?: number
      now?: () => number
      isCurrent?: () => boolean
      canContinue?: () => boolean
    }
  ): Promise<AutomaticPaneMoveResult> {
    const now = options?.now ?? this.deps.now ?? Date.now
    const deadline = options?.deadline
    try {
      const target = options?.target !== undefined ? options.target : terminal.hostAccount()
      if (options?.isCurrent && !options.isCurrent()) {
        return { moved: false, reason: 'superseded' }
      }
      if (!this.deps.isSwitchingEnabled()) {
        this.holders.clear(provider)
        return { moved: false, reason: 'disabled' }
      }
      if (deadline !== undefined && now() >= deadline) {
        return { moved: false, reason: 'timeout' }
      }
      const account = terminal.paneAccount(pane)
      if (account === undefined) {
        return { moved: false, reason: 'unknown_account' }
      }
      if (account === target) {
        return { moved: false, reason: 'same_account' }
      }
      if (!terminal.resumes || pane.cannotFollow) {
        return { moved: false, reason: 'cannot_follow' }
      }
      if (!isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))) {
        return { moved: false, reason: 'not_idle' }
      }
      const refusal = this.deps.restartRefusalBeforeStop(pane.pty)
      if (refusal !== null) {
        return { moved: false, reason: refusal }
      }
      if (pane.session) {
        const scan = this.holders.isShared(provider, terminal, pane, target)
        const shared =
          deadline === undefined
            ? { ok: true as const, value: await scan }
            : await awaitWithinDeadline(scan, deadline, now)
        if (!shared.ok) {
          return { moved: false, reason: 'timeout' }
        }
        if (shared.value) {
          return { moved: false, reason: 'shared_session' }
        }
      }
      const revision = terminal.accountRevision?.()
      const sameAccount = () =>
        terminal.accountRevision?.() === revision && terminal.hostAccount() === target
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.resumes &&
        sameAccount() &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) &&
        options?.isCurrent?.() !== false &&
        (deadline === undefined || now() < deadline)
      const followupPrompt =
        this.deps.continuesAfterUsageLimit?.() === true
          ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          : undefined
      const restart = this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        {
          agent: pane.agent,
          providerSession: pane.session,
          alreadyAtRest: true,
          useSelectedAccount: true,
          assertBeforeCreate: () => {
            if (!sameAccount()) {
              throw new Error('pane_restart_account_changed')
            }
          },
          ...(followupPrompt && {
            followupPrompt,
            assertBeforeFollowup: () => {
              if (
                (deadline !== undefined && now() >= deadline) ||
                options?.canContinue?.() === false ||
                !this.deps.isSwitchingEnabled() ||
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
      // The runtime owns the restart until it settles, even if this caller stops waiting.
      const completion = restart.then((result): AutomaticPaneMoveResult => {
        if (!result.ok || result.keptOldAccount) {
          return { moved: false, reason: result.ok ? 'kept_old_account' : result.reason }
        }
        const launchAccount = sameAccount() ? target : undefined
        if (launchAccount !== undefined || provider === 'claude') {
          terminal.noteRestarted?.(result.ptyId, launchAccount, {
            previousPtyId: pane.pty.ptyId,
            session: pane.session
          })
        }
        this.holders.noteRestarted(
          provider,
          pane.pty.ptyId,
          result.ptyId,
          pane.paneKey,
          pane.session?.id ?? null
        )
        return { moved: true, ptyId: result.ptyId, followupAccepted: result.followupAccepted }
      })
      if (deadline === undefined) {
        return await completion
      }
      const waited = await awaitWithinDeadline(completion, deadline, now)
      return waited.ok ? waited.value : { moved: false, reason: 'timeout' }
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
      return { moved: false, reason: 'error' }
    }
  }
}
