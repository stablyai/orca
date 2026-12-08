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

export type AutomaticPaneMoveDeps = {
  isSwitchingEnabled: () => boolean
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  restartAgentPaneInPlace: (
    ptyId: string,
    session: { agent: TuiAgent; providerSession: AgentProviderSessionMetadata | null },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

/** Moves a provider's idle local terminals off a spent account after a committed automatic switch. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  private readonly pendingSpentAccounts = new Map<
    AutomaticSwitchProvider,
    { accounts: Set<string | null>; allowAny: boolean }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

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
    const previous = this.chains.get(provider) ?? Promise.resolve()
    const next = previous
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

  private async runPass(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter
  ): Promise<void> {
    const pending = this.pendingSpentAccounts.get(provider)
    if (!pending || (!pending.allowAny && pending.accounts.size === 0)) {
      return
    }
    if (!terminal.resumes || !this.deps.isSwitchingEnabled()) {
      pending.accounts.clear()
      pending.allowAny = false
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
        pending.accounts.clear()
        pending.allowAny = false
        return
      }
      if (terminal.hostAccount() !== targetAccount) {
        superseded = true
        break
      }
      if (
        !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
        pane.cannotFollow ||
        (pane.session && (holders.get(pane.session.id) ?? 0) > 1) ||
        this.deps.restartRefusalBeforeStop(pane.pty) !== null
      ) {
        continue
      }
      const account = terminal.paneAccount(pane)
      if (
        account === undefined ||
        account === targetAccount ||
        (!pending.allowAny && !pending.accounts.has(account))
      ) {
        continue
      }
      await this.restartPane(provider, terminal, pane, targetAccount)
    }
    if (!superseded && terminal.hostAccount() === targetAccount) {
      pending.accounts.clear()
      pending.allowAny = false
    }
  }

  private async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null
  ): Promise<void> {
    try {
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        { agent: pane.agent, providerSession: pane.session },
        async () => canMoveNow() && ((await terminal.paneStillMoves?.(pane)) ?? true),
        canMoveNow
      )
      if (!result.ok) {
        console.warn('[runtime] a terminal did not move after automatic account switch', {
          provider,
          ptyId: pane.pty.ptyId,
          reason: result.reason
        })
        return
      }
      // Record targetAccount even if another switch landed mid-spawn so the queued pass moves it onward.
      terminal.noteRestarted?.(result.ptyId, targetAccount, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
    }
  }
}
