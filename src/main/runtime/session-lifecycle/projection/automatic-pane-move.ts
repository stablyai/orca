import { workspaceRunsOwnAccount } from '../../../providers/accounts/workspace-account-pin'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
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
  beforeIdleMove?: (paneKey: string) => Promise<void>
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
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export const TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS = 90_000

type Provider = AutomaticSwitchProvider
type LimitedPaneMove = { followupAccepted?: Promise<boolean>; canMove?: () => boolean }

/** Moves a provider's idle local terminals off a spent account after a committed automatic switch. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  private readonly notedLimitedByProvider = new Map<Provider, Map<string, LimitedPaneMove>>()
  private readonly followupAcceptedByPtyId = new Map<string, Promise<boolean>>()
  private readonly holders = new AutomaticPaneHolderStore()
  private readonly pendingSpentAccounts = new Map<
    AutomaticSwitchProvider,
    { accounts: Set<string | null>; allowAny: boolean }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  followupAccepted(ptyId: string): Promise<boolean> {
    return this.followupAcceptedByPtyId.get(ptyId) ?? Promise.resolve(false)
  }

  whenIdle = (provider: Provider) =>
    (this.chains.get(provider) ?? Promise.resolve()).then(() => undefined)

  clearHolderSnapshots = (provider?: Provider) => this.holders.clear(provider)

  notePtyExited = (ptyId: string) => this.holders.notePtyExited(ptyId)

  noteLimitedPane(provider: AutomaticSwitchProvider, paneKey: string): LimitedPaneMove {
    const noted = this.notedLimitedByProvider.get(provider) ?? new Map()
    const move: LimitedPaneMove = {}
    noted.set(paneKey, move)
    this.notedLimitedByProvider.set(provider, noted)
    return move
  }

  unnoteLimitedPane(provider: AutomaticSwitchProvider, key: string, move: LimitedPaneMove): void {
    const noted = this.notedLimitedByProvider.get(provider)
    if (noted?.get(key) === move) {
      noted.delete(key)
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

  movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: { continueAfterLimit?: boolean; current?: () => boolean }
  ): Promise<boolean> {
    const owner = this.notedLimitedByProvider.get(provider)?.get(pane.paneKey)
    const next = (this.chains.get(provider) ?? Promise.resolve())
      .then(async () => {
        const target = terminal.hostAccount()
        const current = terminal.paneForKey?.(pane.paneKey)
        if (
          current &&
          current.pty.ptyId !== pane.pty.ptyId &&
          terminal.paneAccount(current) === target
        ) {
          return (
            provider !== 'antigravity' ||
            (!!pane.session?.id && current.session?.id === pane.session.id)
          )
        }
        if (!this.deps.isSwitchingEnabled()) {
          this.holders.clear(provider)
          return false
        }
        const account = terminal.paneAccount(pane)
        if (
          account === undefined ||
          account === target ||
          owner?.canMove?.() === false ||
          workspaceRunsOwnAccount(provider, pane.pty) ||
          !terminal.resumes ||
          pane.cannotFollow ||
          !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
          this.deps.restartRefusalBeforeStop(pane.pty) !== null ||
          (pane.session && (await this.holders.isShared(provider, terminal, pane, target))) ||
          options?.current?.() === false
        ) {
          return false
        }
        const follow = options?.continueAfterLimit === true
        return owner && this.notedLimitedByProvider.get(provider)?.get(pane.paneKey) !== owner
          ? false
          : this.restartPane(provider, terminal, pane, target, follow)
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
      // The originating stop checks its own account history and session before resuming.
      if (provider === 'antigravity' && limitMove) {
        continue
      }
      const follow = limitMove !== undefined
      const moved = await this.restartPane(provider, terminal, pane, targetAccount, follow)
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
    try {
      const limitMove = this.notedLimitedByProvider.get(provider)?.get(pane.paneKey)
      const ownsMove = () =>
        !limitMove || this.notedLimitedByProvider.get(provider)?.get(pane.paneKey) === limitMove
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.resumes &&
        terminal.hostAccount() === targetAccount &&
        ownsMove() &&
        limitMove?.canMove?.() !== false &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const follow = continueAfterLimit && this.deps.continuesAfterUsageLimit?.() === true
      if (limitMove && !canMoveNow()) {
        return false
      }
      if (!continueAfterLimit && !limitMove) {
        await this.deps.beforeIdleMove?.(pane.paneKey)
      }
      const result = await this.deps.restartAgentPaneInPlace(
        pane.pty.ptyId,
        {
          agent: pane.agent,
          providerSession: pane.session,
          alreadyAtRest: true,
          useSelectedAccount: true,
          // The restart reads this after retiring the old pane, which can outlive its owner.
          get followupPrompt() {
            return follow && ownsMove() ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE : undefined
          },
          ...(follow &&
            terminal.continueBeforePaste && {
              followupBeforePaste: (ptyId) => terminal.continueBeforePaste!(pane, ptyId)
            })
        },
        async () => canMoveNow() && ((await terminal.paneStillMoves?.(pane)) ?? true),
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
        return false
      }
      const { ptyId, followupAccepted } = result
      const accepted =
        followupAccepted && withTimeout(followupAccepted, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS, false)
      if (limitMove) {
        limitMove.followupAccepted = accepted ?? Promise.resolve(false)
      }
      if (accepted) {
        this.followupAcceptedByPtyId.set(ptyId, accepted)
        void accepted.then(() => {
          if (this.followupAcceptedByPtyId.get(ptyId) === accepted) {
            this.followupAcceptedByPtyId.delete(ptyId)
          }
        })
      }
      // Record targetAccount even if another switch landed mid-spawn so the queued pass moves it onward.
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
      return true
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
      return false
    }
  }
}
