import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneHolderStore } from './automatic-pane-holders'
import {
  isAgentPaneIdlePhase,
  moveSingleAgentPane,
  type SinglePaneAccountMoveDeps
} from './single-pane-account-move'

export type AutomaticPaneMoveDeps = SinglePaneAccountMoveDeps & {
  isSwitchingEnabled: () => boolean
}

export { isAgentPaneIdlePhase }

export const TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS = 90_000

type LimitedPaneMove = { followupAccepted?: Promise<boolean> }

/** Moves a provider's idle local terminals off a spent account after a committed automatic switch. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  private readonly notedLimitedByProvider = new Map<
    AutomaticSwitchProvider,
    Map<string, LimitedPaneMove>
  >()
  private readonly followupAcceptedByPtyId = new Map<string, Promise<boolean>>()
  private readonly holders = new AutomaticPaneHolderStore()
  private readonly pendingSpentAccounts = new Map<
    AutomaticSwitchProvider,
    { accounts: Set<string | null>; allowAny: boolean }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  get holderStore(): AutomaticPaneHolderStore {
    return this.holders
  }

  followupAccepted(ptyId: string): Promise<boolean> {
    return this.followupAcceptedByPtyId.get(ptyId) ?? Promise.resolve(false)
  }

  whenIdle(provider: AutomaticSwitchProvider): Promise<void> {
    return (this.chains.get(provider) ?? Promise.resolve()).then(() => undefined)
  }

  clearHolderSnapshots(provider?: AutomaticSwitchProvider): void {
    this.holders.clear(provider)
  }

  notePtyExited(ptyId: string): void {
    this.holders.notePtyExited(ptyId)
  }

  noteLimitedPane(provider: AutomaticSwitchProvider, paneKey: string): LimitedPaneMove {
    const noted = this.notedLimitedByProvider.get(provider) ?? new Map()
    const move: LimitedPaneMove = {}
    noted.set(paneKey, move)
    this.notedLimitedByProvider.set(provider, noted)
    return move
  }

  unnoteLimitedPane(
    provider: AutomaticSwitchProvider,
    paneKey: string,
    move: LimitedPaneMove
  ): void {
    const noted = this.notedLimitedByProvider.get(provider)
    if (noted?.get(paneKey) === move) {
      noted.delete(paneKey)
    }
    if (noted?.size === 0) {
      this.notedLimitedByProvider.delete(provider)
    }
  }

  moveAfterSwitch(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    fromAccountId: string | null | undefined
  ): Promise<void> {
    let pending = this.pendingSpentAccounts.get(provider)
    if (!pending) {
      pending = { accounts: new Set(), allowAny: false }
      this.pendingSpentAccounts.set(provider, pending)
    }
    if (fromAccountId === undefined) {
      pending.allowAny = true
    } else {
      pending.accounts.add(fromAccountId)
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

  /** Moves one already-idle pane off a spent account onto the host's current account. */
  movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: { continueAfterLimit?: boolean }
  ): Promise<boolean> {
    const next = (this.chains.get(provider) ?? Promise.resolve())
      .then(async () => {
        const target = terminal.hostAccount()
        const current = terminal.paneForKey?.(pane.paneKey)
        if (
          current &&
          current.pty.ptyId !== pane.pty.ptyId &&
          terminal.paneAccount(current) === target
        ) {
          return true
        }
        if (!this.deps.isSwitchingEnabled()) {
          this.holders.clear(provider)
          return false
        }
        const account = terminal.paneAccount(pane)
        // Check cheap refusals BEFORE enumerating the provider's panes for shared-session detection.
        if (
          account === undefined ||
          account === target ||
          !terminal.resumes ||
          pane.cannotFollow ||
          !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
          this.deps.restartRefusalBeforeStop(pane.pty) !== null ||
          (pane.session && (await this.holders.isShared(provider, terminal, pane, target)))
        ) {
          return false
        }
        return this.restartPane(
          provider,
          terminal,
          pane,
          target,
          options?.continueAfterLimit === true
        )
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
      pending.allowAny = false
    }
    if (!this.deps.isSwitchingEnabled()) {
      this.holders.clear(provider)
      clear()
      return
    }
    const targetAccount = terminal.hostAccount()
    const { panes, snapshot } = await this.holders.scan(provider, terminal, targetAccount)
    const { holders } = snapshot
    let superseded = false
    for (const pane of panes) {
      if (!this.deps.isSwitchingEnabled()) {
        this.holders.clear(provider)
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
        (!pending.allowAny && !pending.accounts.has(account)) ||
        !terminal.resumes ||
        pane.cannotFollow ||
        (pane.session && (holders.get(pane.session.id) ?? 0) > 1) ||
        !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
        this.deps.restartRefusalBeforeStop(pane.pty) !== null
      ) {
        continue
      }
      const limitMove = this.notedLimitedByProvider.get(provider)?.get(pane.paneKey)
      const moved = await this.restartPane(
        provider,
        terminal,
        pane,
        targetAccount,
        limitMove !== undefined
      )
      if (moved && limitMove) {
        this.unnoteLimitedPane(provider, pane.paneKey, limitMove)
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
  ): Promise<boolean> {
    const limitMove = this.notedLimitedByProvider.get(provider)?.get(pane.paneKey)
    const outcome = await moveSingleAgentPane(this.deps, {
      provider,
      terminal,
      pane,
      targetAccount,
      continueAfterLimit,
      skipBeforeIdleMove: Boolean(limitMove),
      checkDraft: false,
      holders: this.holders,
      stillAllowed: () => this.deps.isSwitchingEnabled() && terminal.hostAccount() === targetAccount
    })
    if (outcome.status !== 'moved') {
      return false
    }
    if (outcome.followupAccepted) {
      const { ptyId, followupAccepted } = outcome
      const accepted = withTimeout(followupAccepted, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS, false)
      this.followupAcceptedByPtyId.set(ptyId, accepted)
      // The stop still owns its result if a later pane delays the queued pass.
      if (limitMove) {
        limitMove.followupAccepted = accepted
      }
      void accepted.then(() => {
        if (this.followupAcceptedByPtyId.get(ptyId) === accepted) {
          this.followupAcceptedByPtyId.delete(ptyId)
        }
      })
    }
    return true
  }
}
