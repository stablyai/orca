import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AgentPaneRestartRefusal, AgentPaneRestartResult } from './restart-agent-pane-in-place'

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
      alreadyAtRest?: boolean
    },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
  onPaneCannotFollow?: (
    pane: AutomaticSwitchTerminalPane,
    context: { provider: AutomaticSwitchProvider; movedToLabel?: string; reason?: string }
  ) => void
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

/** Moves a provider's idle local terminals off a spent account after a committed automatic switch. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  private readonly movedPtyIds = new Set<string>()
  private readonly watchedPtyIds = new Set<string>()
  private readonly watchedMovedPtyIds = new Set<string>()
  private readonly notedLimitedByProvider = new Map<AutomaticSwitchProvider, Set<string>>()
  private readonly pendingSpentAccounts = new Map<
    AutomaticSwitchProvider,
    {
      accounts: Set<string | null>
      allowAny: boolean
      limitedPaneKeys: Set<string>
      movedToLabel?: string
    }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  whenIdle(provider: AutomaticSwitchProvider): Promise<void> {
    return (this.chains.get(provider) ?? Promise.resolve()).then(() => undefined)
  }

  noteLimitedPane(provider: AutomaticSwitchProvider, paneKey: string): void {
    const set = this.notedLimitedByProvider.get(provider) ?? new Set()
    this.notedLimitedByProvider.set(provider, set)
    set.add(paneKey)
  }

  unnoteLimitedPane(provider: AutomaticSwitchProvider, paneKey: string): void {
    const set = this.notedLimitedByProvider.get(provider)
    set?.delete(paneKey)
    if (set?.size === 0) {
      this.notedLimitedByProvider.delete(provider)
    }
  }

  watchMovedPty(ptyId: string): void {
    this.watchedPtyIds.add(ptyId)
  }
  unwatchMovedPty(ptyId: string): void {
    this.watchedPtyIds.delete(ptyId)
    this.watchedMovedPtyIds.delete(ptyId)
  }
  wasPtyMoved(ptyId: string): boolean {
    return this.watchedMovedPtyIds.has(ptyId) || this.movedPtyIds.has(ptyId)
  }

  moveAfterSwitch(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    fromAccountId: string | null | undefined,
    options?: { limitedPaneKeys?: ReadonlySet<string>; movedToLabel?: string }
  ): Promise<void> {
    let pending = this.pendingSpentAccounts.get(provider)
    if (!pending) {
      pending = { accounts: new Set(), allowAny: false, limitedPaneKeys: new Set() }
      this.pendingSpentAccounts.set(provider, pending)
    }
    if (fromAccountId === undefined) {
      pending.allowAny = true
    } else {
      pending.accounts.add(fromAccountId)
    }
    for (const paneKey of options?.limitedPaneKeys ?? []) {
      pending.limitedPaneKeys.add(paneKey)
    }
    if (options?.movedToLabel !== undefined) {
      pending.movedToLabel = options.movedToLabel
    }
    const next = (this.chains.get(provider) ?? Promise.resolve())
      .then(() => this.runPass(provider, terminal))
      .catch((error: unknown) => {
        console.warn('[runtime] could not move running terminals after automatic account switch', {
          provider,
          error
        })
      })
    this.chains.set(provider, next)
    return next
  }

  private noteCannotFollow(
    pane: AutomaticSwitchTerminalPane,
    provider: AutomaticSwitchProvider,
    movedToLabel?: string,
    reason?: string
  ): void {
    this.deps.onPaneCannotFollow?.(pane, { provider, movedToLabel, ...(reason && { reason }) })
  }

  /** Moves one already-idle pane off a spent account onto the host's current account. */
  movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: { continueAfterLimit?: boolean; movedToLabel?: string }
  ): Promise<boolean> {
    const next = (this.chains.get(provider) ?? Promise.resolve())
      .then(async () => {
        if (this.wasPtyMoved(pane.pty.ptyId)) {
          return true
        }
        const target = terminal.hostAccount()
        const account = this.deps.isSwitchingEnabled() ? terminal.paneAccount(pane) : undefined
        if (account === undefined || account === target) {
          return false
        }
        // Check cheap refusals BEFORE enumerating the provider's panes for shared-session detection.
        if (!terminal.resumes || pane.cannotFollow) {
          this.noteCannotFollow(pane, provider, options?.movedToLabel)
          return false
        }
        if (!isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))) {
          return false
        }
        const refusal = this.deps.restartRefusalBeforeStop(pane.pty)
        if (refusal !== null) {
          if (refusal !== 'busy') {
            this.noteCannotFollow(pane, provider, options?.movedToLabel, refusal)
          }
          return false
        }
        if (
          pane.session &&
          (await terminal.panes()).filter((p) => p.session?.id === pane.session?.id).length > 1
        ) {
          this.noteCannotFollow(pane, provider, options?.movedToLabel, 'shared_session')
          return false
        }
        const outcome = await this.restartPane(
          provider,
          terminal,
          pane,
          target,
          options?.continueAfterLimit === true
        )
        if (outcome !== 'moved' && outcome !== 'busy' && outcome !== 'not_local') {
          this.noteCannotFollow(pane, provider, options?.movedToLabel, outcome)
        }
        return outcome === 'moved'
      })
      .catch((error: unknown) => {
        console.warn('[runtime] could not move a terminal at turn end', { provider, error })
        return false
      })
    this.chains.set(provider, next)
    return next
  }

  private async runPass(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter
  ): Promise<void> {
    const pending = this.pendingSpentAccounts.get(provider)
    if (!pending || (!pending.allowAny && pending.accounts.size === 0)) {
      return
    }
    const clear = () => {
      pending.accounts.clear()
      pending.limitedPaneKeys.clear()
      pending.allowAny = false
    }
    if (!this.deps.isSwitchingEnabled()) {
      clear()
      return
    }
    const targetAccount = terminal.hostAccount()
    const panes = await terminal.panes()
    const holders = new Map<string, number>()
    for (const { session } of panes) {
      if (session) {
        holders.set(session.id, (holders.get(session.id) ?? 0) + 1)
      }
    }
    let superseded = false
    for (const pane of panes) {
      if (!this.deps.isSwitchingEnabled()) {
        clear()
        return
      }
      if (terminal.hostAccount() !== targetAccount) {
        superseded = true
        break
      }
      const account = terminal.paneAccount(pane)
      if (
        account === undefined ||
        account === targetAccount ||
        (!pending.allowAny && !pending.accounts.has(account))
      ) {
        continue
      }
      if (!terminal.resumes || pane.cannotFollow) {
        this.noteCannotFollow(pane, provider, pending.movedToLabel)
        continue
      }
      if (pane.session && (holders.get(pane.session.id) ?? 0) > 1) {
        this.noteCannotFollow(pane, provider, pending.movedToLabel, 'shared_session')
        continue
      }
      if (!isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))) {
        continue
      }
      const noted = this.notedLimitedByProvider.get(provider)
      const continueAfterLimit =
        pending.limitedPaneKeys.has(pane.paneKey) || Boolean(noted?.has(pane.paneKey))
      const outcome =
        this.deps.restartRefusalBeforeStop(pane.pty) ??
        (await this.restartPane(provider, terminal, pane, targetAccount, continueAfterLimit))
      if (outcome === 'moved') {
        noted?.delete(pane.paneKey)
      } else if (outcome !== 'busy' && outcome !== 'not_local') {
        this.noteCannotFollow(pane, provider, pending.movedToLabel, outcome)
      }
    }
    if (!superseded && terminal.hostAccount() === targetAccount) {
      clear()
    }
  }

  private async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null,
    continueAfterLimit: boolean
  ): Promise<'moved' | AgentPaneRestartRefusal | 'error'> {
    try {
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const followupPrompt =
        continueAfterLimit && this.deps.continuesAfterUsageLimit?.() === true
          ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          : undefined
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        {
          agent: pane.agent,
          providerSession: pane.session,
          alreadyAtRest: true,
          ...(followupPrompt && { followupPrompt })
        },
        async () => canMoveNow() && ((await terminal.paneStillMoves?.(pane)) ?? true),
        canMoveNow
      )
      if (!result.ok) {
        console.warn('[runtime] a terminal did not move after automatic account switch', {
          provider,
          ptyId: pane.pty.ptyId,
          reason: result.reason
        })
        return result.reason
      }
      if (this.watchedPtyIds.has(pane.pty.ptyId)) {
        this.watchedMovedPtyIds.add(pane.pty.ptyId)
      }
      this.movedPtyIds.add(pane.pty.ptyId)
      if (this.movedPtyIds.size > 256) {
        this.movedPtyIds.delete(this.movedPtyIds.values().next().value!)
      }
      // Record targetAccount even if another switch landed mid-spawn so the queued pass moves it onward.
      terminal.noteRestarted?.(result.ptyId, targetAccount, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
      return 'moved'
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
      return 'error'
    }
  }
}
