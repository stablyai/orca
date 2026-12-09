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
import type { AgentPaneRestartResult } from './restart-agent-pane-in-place'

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
      alreadyAtRest?: boolean
    },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
}

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

/** Moves a usage-limited local terminal off its spent account once it is idle. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  private readonly notedLimitedByProvider = new Map<AutomaticSwitchProvider, Set<string>>()
  /** One pane inventory shared by a burst of queued moves, so N limited panes list panes once. */
  private readonly burstInventories = new Map<
    AutomaticSwitchProvider,
    { queued: number; panes?: Promise<readonly AutomaticSwitchTerminalPane[]> }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  continuesAfterLimit = (): boolean => this.deps.continuesAfterUsageLimit?.() === true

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

  /** Moves one already-idle pane off a spent account onto the host's current account. */
  movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: { continueAfterLimit?: boolean }
  ): Promise<boolean> {
    const burst = this.burstInventories.get(provider) ?? { queued: 0 }
    this.burstInventories.set(provider, burst)
    burst.queued += 1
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
        const account = this.deps.isSwitchingEnabled() ? terminal.paneAccount(pane) : undefined
        // Check cheap refusals BEFORE enumerating the provider's panes for shared-session detection.
        if (
          account === undefined ||
          account === target ||
          !terminal.resumes ||
          pane.cannotFollow ||
          !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
          this.deps.restartRefusalBeforeStop(pane.pty) !== null ||
          (pane.session &&
            (await (burst.panes ??= terminal.panes())).filter(
              (p) => p.session?.id === pane.session?.id
            ).length > 1)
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
      .finally(() => {
        burst.queued -= 1
        if (burst.queued === 0 && this.burstInventories.get(provider) === burst) {
          this.burstInventories.delete(provider)
        }
      })
    this.chains.set(provider, next)
    return next
  }

  private async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null,
    continueAfterLimit: boolean
  ): Promise<boolean> {
    try {
      const canMoveNow = () =>
        this.deps.isSwitchingEnabled() &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const followupPrompt =
        continueAfterLimit && this.deps.continuesAfterUsageLimit?.() === true
          ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
          : undefined
      if (!continueAfterLimit && !this.notedLimitedByProvider.get(provider)?.has(pane.paneKey)) {
        await this.deps.beforeIdleMove?.(pane.paneKey)
      }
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
        return false
      }
      // Record targetAccount even if another switch landed mid-spawn, so a later move compares against it.
      terminal.noteRestarted?.(result.ptyId, targetAccount, {
        previousPtyId: pane.pty.ptyId,
        session: pane.session
      })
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
