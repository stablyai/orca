import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AgentPaneRestartResult } from './restart-agent-pane-in-place'
import { AutomaticPaneHolderStore } from './automatic-pane-holders'

export type AutomaticPaneMoveDeps = {
  isSwitchingEnabled: () => boolean
  continuesAfterUsageLimit?: () => boolean
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  restartAgentPaneInPlace: (
    ptyId: string,
    session: {
      agent: TuiAgent
      providerSession: AgentProviderSessionMetadata | null
      followupPrompt?: string
      followupBeforePaste?: (ptyId: string) => Promise<string | undefined>
      alreadyAtRest?: boolean
      useSelectedAccount?: true
    },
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
      allowSameAccount?: boolean
      deadline?: number
      now?: () => number
      isCurrent?: () => boolean
      canContinue?: () => boolean
    }
  ): Promise<AutomaticPaneMoveResult> {
    const now = options?.now ?? this.deps.now ?? Date.now
    try {
      const target = options?.target !== undefined ? options.target : terminal.hostAccount()
      if (options?.isCurrent && !options.isCurrent()) {
        return { moved: false, reason: 'superseded' }
      }
      if (!this.deps.isSwitchingEnabled()) {
        this.holders.clear(provider)
        return { moved: false, reason: 'disabled' }
      }
      if (options?.deadline !== undefined && now() >= options.deadline) {
        return { moved: false, reason: 'timeout' }
      }
      const account = terminal.paneAccount(pane)
      if (account === undefined) {
        return { moved: false, reason: 'unknown_account' }
      }
      if (account === target && !options?.allowSameAccount) {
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
        const shared =
          options?.deadline !== undefined
            ? await withTimeoutResult(
                this.holders.isShared(provider, terminal, pane, target),
                Math.max(1, options.deadline - now())
              )
            : {
                ok: true as const,
                value: await this.holders.isShared(provider, terminal, pane, target)
              }
        if (!shared.ok) {
          return { moved: false, reason: 'timeout' }
        }
        if (shared.value) {
          return { moved: false, reason: 'shared_session' }
        }
      }
      return await this.restartPane(
        provider,
        terminal,
        pane,
        target,
        options?.deadline,
        now,
        options?.isCurrent,
        options?.canContinue
      )
    } catch (error: unknown) {
      console.warn('[runtime] could not move a terminal at turn end', { provider, error })
      return { moved: false, reason: 'error' }
    }
  }

  private async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null,
    deadline?: number,
    clock?: () => number,
    isCurrent?: () => boolean,
    canContinue?: () => boolean
  ): Promise<AutomaticPaneMoveResult> {
    const now = clock ?? this.deps.now ?? Date.now
    try {
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.resumes &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) &&
        (isCurrent === undefined || isCurrent()) &&
        (deadline === undefined || now() < deadline)
      const followupPrompt =
        this.deps.continuesAfterUsageLimit?.() === true
          ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          : undefined
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        {
          agent: pane.agent,
          providerSession: pane.session,
          alreadyAtRest: true,
          useSelectedAccount: true,
          ...(followupPrompt && {
            get followupPrompt() {
              return canContinue?.() === false ? undefined : followupPrompt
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
          if (!terminal.paneStillMoves) {
            return true
          }
          if (deadline === undefined) {
            return await terminal.paneStillMoves(pane)
          }
          const remaining = deadline - now()
          if (remaining <= 0) {
            return false
          }
          const check = await withTimeoutResult(
            Promise.resolve(terminal.paneStillMoves(pane)),
            remaining
          )
          return check.ok && check.value
        },
        canMoveNow
      )
      if (!result.ok || result.keptOldAccount) {
        if (!result.ok) {
          console.warn('[runtime] a terminal did not move after automatic account switch', {
            provider,
            ptyId: pane.pty.ptyId,
            reason: result.reason
          })
        }
        return { moved: false, reason: result.ok ? 'kept_old_account' : result.reason }
      }
      terminal.noteRestarted?.(result.ptyId, targetAccount, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
      this.holders.noteRestarted(
        provider,
        pane.pty.ptyId,
        result.ptyId,
        pane.paneKey,
        pane.session?.id ?? null
      )
      return {
        moved: true,
        ptyId: result.ptyId,
        ...(result.followupAccepted ? { followupAccepted: result.followupAccepted } : {})
      }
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
