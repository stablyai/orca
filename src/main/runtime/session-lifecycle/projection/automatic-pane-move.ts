import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { AgentPaneRestartRefusal } from './restart-agent-pane-types'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import type { AgentPhase } from '#shared/agent-status/lifecycle/agent-transitions'
import type {
  ForegroundRefusal,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PaneRestarts } from '../pane-restarts-contract'
import { AutomaticPaneHolderStore } from './automatic-pane-holders'
import { startSpan } from '../../../observability/tracer'

export type AutomaticPaneMoveDeps = {
  readTypedInputRevision?: (ptyId: string) => number
  paneRestartDispatchId?: (paneKey: string) => string | null | undefined
  capturePaneRestartWorker?: (pane: AutomaticSwitchTerminalPane) => PaneRestartWorker
  isSwitchingEnabled: (provider: Provider) => boolean
  continuesAfterUsageLimit?: (provider: Provider) => boolean
  phaseOf: (paneKey: string) => AgentPhase
  /** `UNSENT_INPUT` when the restart would discard text in the prompt. */
  restartRefusalBeforeStop: (
    pty: RuntimePtyWorktreeRecord
  ) => AgentPaneRestartRefusal | typeof UNSENT_INPUT | null
  /** Whether the prompt holds unsent text once its screen has caught up; null, which still moves, when unreadable. */
  readUnsentText?: (ptyId: string) => Promise<boolean | null>
  onHeldForUnsentText?: (
    provider: AutomaticSwitchProvider,
    pane: AutomaticSwitchTerminalPane
  ) => void
  restartAgentPaneInPlace: (
    ...args: Required<Parameters<PaneRestarts['restartAgentPaneInPlace']>>
  ) => ReturnType<PaneRestarts['restartAgentPaneInPlace']>
}

type Refusal = AgentPaneRestartRefusal | ForegroundRefusal | typeof UNSENT_INPUT
export type AutomaticPaneMoveResult =
  | { moved: true; ptyId?: string; followupAccepted?: Promise<boolean> }
  | {
      moved: false
      reason:
        | Refusal
        | 'disabled'
        | 'cannot_follow'
        | 'workspace_pinned'
        | 'not_eligible'
        | 'kept_old_account'
        | 'error'
    }

type MoveOptions = {
  onHold?: (reason: TerminalHoldReason) => void
  onRecovered?: () => void
  selected?: boolean
  worker?: PaneRestartWorker
  target?: string | null
  deadline?: number
  now?: () => number
  isCurrent?: () => boolean
  canContinue?: () => boolean
  /** Replaces the idle check: a turn a limit ended rests under its background commands. */
  atRest?: () => boolean
  beforeFollowup?: (ptyId: string) => void
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export const TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS = 90_000

export const UNSENT_INPUT = 'unsent_input'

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
    const { incarnationId, launchToken } = pane.pty
    const atRest = options?.atRest ?? (() => isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)))
    const inputRevision = this.deps.readTypedInputRevision?.(pane.pty.ptyId)
    try {
      const target = options?.target !== undefined ? options.target : terminal.hostAccount()
      if (options?.isCurrent && !options.isCurrent()) {
        return { moved: false, reason: 'superseded' }
      }
      const enabled = () => options?.selected || this.deps.isSwitchingEnabled(provider)
      if (!enabled()) {
        this.holders.clear(provider)
        return { moved: false, reason: 'disabled' }
      }
      if (!terminal.resumes || pane.cannotFollow || (options?.selected && !pane.session?.id)) {
        options?.onHold?.(
          pane.cannotFollowReason ?? (pane.session?.id ? 'restart_unavailable' : 'missing_session')
        )
        return { moved: false, reason: 'cannot_follow' }
      }
      // A pinned workspace's pane restarts on its own account, so a switch never moves it.
      if (workspaceRunsOwnAccount(provider, pane.pty)) {
        return { moved: false, reason: 'workspace_pinned' }
      }
      const account = terminal.paneAccount(pane)
      if (account === undefined || account === target || !atRest()) {
        return { moved: false, reason: 'not_eligible' }
      }
      const trace = (outcome: 'moved' | typeof UNSENT_INPUT) =>
        startSpan('accounts.pane_move', {
          attributes: {
            provider,
            from: account,
            to: target,
            cause: options?.selected ? 'person' : 'automatic',
            outcome
          }
        }).end()
      const refuse = (reason: Refusal): AutomaticPaneMoveResult => {
        if (reason === UNSENT_INPUT) {
          trace(reason)
          this.deps.onHeldForUnsentText?.(provider, pane)
        }
        return { moved: false, reason }
      }
      let refusal: Refusal | null = this.deps.restartRefusalBeforeStop(pane.pty)
      if (refusal !== null) {
        return refuse(refusal)
      }
      if (pane.session && (await this.holders.isShared(provider, terminal, pane, target))) {
        return { moved: false, reason: 'shared_session' }
      }
      const revision = terminal.accountRevision?.()
      const sameAccount = () =>
        terminal.accountRevision?.() === revision && terminal.hostAccount() === target
      const sameLaunch = (current: RuntimePtyWorktreeRecord) =>
        current.incarnationId === incarnationId && current.launchToken === launchToken
      // The workspace may be pinned while the move waits, so its stop rechecks the pin.
      const canMoveNow = () =>
        enabled() &&
        terminal.resumes &&
        sameAccount() &&
        !workspaceRunsOwnAccount(provider, pane.pty) &&
        options?.isCurrent?.() !== false &&
        (deadline === undefined || now() < deadline) &&
        atRest()
      const followupPrompt =
        options?.selected || this.deps.continuesAfterUsageLimit?.(provider) === true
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
          onHold: options?.onHold,
          ...(followupPrompt && {
            followupPrompt,
            assertBeforeFollowup: () => {
              const expired = !worker?.dispatched && deadline !== undefined && now() >= deadline
              if (expired || options?.canContinue?.() === false || !enabled() || !sameAccount()) {
                options?.onHold?.(expired ? 'followup_timeout' : 'superseded')
                throw new Error('startup_followup_expired')
              }
            },
            followupBeforePaste: async (ptyId) => {
              options?.beforeFollowup?.(ptyId)
              return terminal.continueBeforePaste?.(pane, ptyId)
            }
          })
        },
        async () => {
          if (!canMoveNow()) {
            options?.onHold?.('superseded')
            return false
          }
          for (const mode of ['initial', 'retry'] as const) {
            const check = Promise.resolve(terminal.paneStillMoves?.(pane, mode) ?? true)
            const result =
              deadline === undefined
                ? { ok: true, value: await check }
                : await awaitWithinDeadline(check, deadline, now)
            if (!result.ok || result.value === false) {
              options?.onHold?.(result.ok ? 'superseded' : 'move_timeout')
              return false
            }
            if (result.value === true) {
              if (mode === 'retry') {
                options?.onRecovered?.()
              }
              break
            }
            // A short-lived member can exit while the process group is being read.
            if (
              result.value !== 'foreground_unknown' ||
              mode === 'retry' ||
              deadline === undefined ||
              now() + 100 >= deadline
            ) {
              refusal = result.value
              return false
            }
            await new Promise((resolve) => setTimeout(resolve, 100))
            if (!canMoveNow()) {
              options?.onHold?.('superseded')
              return false
            }
          }
          if (await this.deps.readUnsentText?.(pane.pty.ptyId)) {
            refusal = UNSENT_INPUT
            return false
          }
          return true
        },
        (current) => {
          refusal = this.deps.restartRefusalBeforeStop(current)
          if (refusal === null && sameLaunch(current)) {
            if (this.deps.readTypedInputRevision?.(current.ptyId) !== inputRevision) {
              options?.onHold?.('new_input')
              return false
            }
            if (canMoveNow()) {
              return true
            }
          }
          options?.onHold?.('superseded')
          return false
        }
      )
      if (!result.ok) {
        return refuse(refusal ?? result.reason)
      }
      if (result.keptOldAccount) {
        return { moved: false, reason: 'kept_old_account' }
      }
      trace('moved')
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
