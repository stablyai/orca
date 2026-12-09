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

/** Moves a local terminal whose own turn hit a usage limit off its spent account once it is idle. */
export class AutomaticPaneMover {
  private readonly chains = new Map<AutomaticSwitchProvider, Promise<unknown>>()
  /** Session holder counts shared by a burst of queued moves, so N moves list panes once. */
  private readonly bursts = new Map<
    AutomaticSwitchProvider,
    { queued: number; holders?: Promise<Map<string, number>> }
  >()

  constructor(private readonly deps: AutomaticPaneMoveDeps) {}

  continuesAfterLimit = (): boolean => this.deps.continuesAfterUsageLimit?.() === true

  whenIdle(provider: AutomaticSwitchProvider): Promise<void> {
    return (this.chains.get(provider) ?? Promise.resolve()).then(() => undefined)
  }

  movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    stillCurrent: () => boolean = () => true
  ): Promise<boolean> {
    const burst = this.bursts.get(provider) ?? { queued: 0 }
    this.bursts.set(provider, burst)
    burst.queued += 1
    const sessionHolders = async (sessionId: string, fresh: boolean): Promise<number> => {
      if (fresh || !burst.holders) {
        burst.holders = terminal.panes().then((panes) => {
          const holders = new Map<string, number>()
          for (const { session } of panes) {
            if (session) {
              holders.set(session.id, (holders.get(session.id) ?? 0) + 1)
            }
          }
          return holders
        })
      }
      return (await burst.holders).get(sessionId) ?? 0
    }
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
          !stillCurrent() ||
          !isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey)) ||
          this.deps.restartRefusalBeforeStop(pane.pty) !== null ||
          // A burst's shared count may be stale; a refusal re-reads the panes first.
          (pane.session &&
            (await sessionHolders(pane.session.id, false)) > 1 &&
            (await sessionHolders(pane.session.id, true)) > 1)
        ) {
          return false
        }
        return this.restartPane(provider, terminal, pane, target, stillCurrent)
      })
      .catch((error: unknown) => {
        console.warn('[runtime] could not move a terminal at turn end', { provider, error })
        return false
      })
      .finally(() => {
        burst.queued -= 1
        if (burst.queued === 0 && this.bursts.get(provider) === burst) {
          this.bursts.delete(provider)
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
    stillCurrent: () => boolean
  ): Promise<boolean> {
    try {
      const canMoveNow = () =>
        stillCurrent() &&
        this.deps.isSwitchingEnabled() &&
        terminal.hostAccount() === targetAccount &&
        isAgentPaneIdlePhase(this.deps.phaseOf(pane.paneKey))
      const followupPrompt = this.continuesAfterLimit()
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
