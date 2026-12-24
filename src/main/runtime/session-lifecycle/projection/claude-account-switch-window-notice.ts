import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { getSelectedClaudeAccountIdInState } from '../../../claude-accounts/selection/runtime-selection'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { claudeHostAccountSwitch } from './claude-host-account-switch'
import { OrcaRuntimeWithClaudeRunningPaneAccountMove } from './claude-running-pane-account-move'

/** After an Orca restart each read asks the terminal's provider for its screen. */
const PROMPT_READ_CONCURRENCY = 4

export abstract class OrcaRuntimeWithClaudeAccountSwitchWindowNotice extends OrcaRuntimeWithClaudeRunningPaneAccountMove {
  private claudeSwitchNotices: Promise<void> = Promise.resolve()

  /** A window moves its own panes and hands over the rest; a host without one moves them all. */
  protected onClaudeAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    if (this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID) {
      return this.moveRunningClaudePanes(change)
    }
    // Chained: prompt reads take time, and the window must hear CLI and phone switches in order.
    this.claudeSwitchNotices = this.claudeSwitchNotices
      .then(() => this.sendClaudeSwitchNotice(change))
      .catch((error: unknown) =>
        console.warn('[runtime] could not tell the window of a Claude account switch', error)
      )
    return Promise.resolve(undefined)
  }

  private async sendClaudeSwitchNotice(change: ClaudeAccountSelectionChange): Promise<void> {
    const promptsReadAt = Date.now()
    const unsentPtyIds = await this.claudePtyIdsWithUnsentText(change)
    const accounts = this.accounts.getClaudeAccountsSnapshot('folders')
    // The window hears its own switches directly: after one, this notice would restart terminals on the selected account.
    if (getSelectedClaudeAccountIdInState(accounts, change.target) === change.after.accountId) {
      this.notifier?.accountSelectedElsewhere?.('claude', {
        ...change,
        unsentPtyIds,
        promptsReadAt
      })
    }
  }

  /** Unreadable prompts count too. Read here because the window holds no screen for the terminals it parked. */
  private async claudePtyIdsWithUnsentText(
    change: ClaudeAccountSelectionChange
  ): Promise<string[]> {
    const { fromAccountId, toAccountId } = claudeHostAccountSwitch(change)
    if (
      fromAccountId === toAccountId ||
      this.store?.getSettings().claudeAccountSwitchRunningSessions === 'keep'
    ) {
      return []
    }
    const claudePtys = this.listConnectedPtys().filter((pty) => this.runsClaudeWithHostLogin(pty))
    const unsent = await mapWithConcurrency(
      claudePtys,
      PROMPT_READ_CONCURRENCY,
      async ({ ptyId }) => {
        await yieldToEventLoop()
        return (await this.readUnsentText(ptyId)) === false ? [] : [ptyId]
      }
    )
    return unsent.flat()
  }

  /** Includes WSL, whose lane a switch can move; SSH and other servers' terminals keep their own logins. */
  private runsClaudeWithHostLogin(pty: RuntimePtyWorktreeRecord): boolean {
    return (
      pty.connectionId === null &&
      !isRemoteRuntimePtyId(pty.ptyId) &&
      (this.getPaneTerminalAgent(pty.ptyId) === 'claude' || this.claudePaneOf(pty) !== null)
    )
  }
}
