import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { getSelectedClaudeAccountIdInState } from '../../../claude-accounts/selection/runtime-selection'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove,
  ClaudeRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { claudeHostAccountSwitch } from './claude-host-account-switch'
import type { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'

/** After an Orca restart each read asks the terminal's provider for its screen. */
const PROMPT_READ_CONCURRENCY = 4

export type ClaudeAccountSwitchNoticesHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  getAccountsWithFolders(): ClaudeRateLimitAccountsState
  hasNoWindow(): boolean
  getNotifier(): Pick<RuntimeNotifier, 'accountSelectedElsewhere'> | null
  readUnsentText(ptyId: string): Promise<boolean | null>
  runsClaude(ptyId: string): boolean
}

/** Who moves running Claude terminals after a switch: the window that shows them, else the host. */
export class ClaudeAccountSwitchNotices {
  private notices: Promise<void> = Promise.resolve()

  constructor(
    private readonly moves: ClaudeRunningPaneMoves,
    private readonly host: ClaudeAccountSwitchNoticesHost
  ) {}

  /** A window moves its own panes and hands over the rest; a host without one moves them all. */
  onAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    if (this.host.hasNoWindow()) {
      return this.moves.move(change)
    }
    // Chained: prompt reads take time, and the window must hear CLI and phone switches in order.
    this.notices = this.notices
      .then(() => this.sendNotice(change))
      .catch((error: unknown) =>
        console.warn('[runtime] could not tell the window of a Claude account switch', error)
      )
    return Promise.resolve(undefined)
  }

  private async sendNotice(change: ClaudeAccountSelectionChange): Promise<void> {
    const promptsReadAt = Date.now()
    const unsentPtyIds = await this.claudePtyIdsWithUnsentText(change)
    const accounts = this.host.getAccountsWithFolders()
    // The window hears its own switches directly: after one, this notice would restart terminals on the selected account.
    if (getSelectedClaudeAccountIdInState(accounts, change.target) === change.after.accountId) {
      this.host.getNotifier()?.accountSelectedElsewhere?.('claude', {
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
      this.host.getSettings()?.claudeAccountSwitchRunningSessions === 'keep'
    ) {
      return []
    }
    const claudePtys = this.moves
      .listConnectedPtys()
      .filter((pty) => this.runsClaudeWithHostLogin(pty))
    const unsent = await mapWithConcurrency(
      claudePtys,
      PROMPT_READ_CONCURRENCY,
      async ({ ptyId }) => {
        await yieldToEventLoop()
        return (await this.host.readUnsentText(ptyId)) === false ? [] : [ptyId]
      }
    )
    return unsent.flat()
  }

  /** Includes WSL, whose lane a switch can move; SSH and other servers' terminals keep their own logins. */
  private runsClaudeWithHostLogin(pty: RuntimePtyWorktreeRecord): boolean {
    return (
      pty.connectionId === null &&
      !isRemoteRuntimePtyId(pty.ptyId) &&
      (this.host.runsClaude(pty.ptyId) || this.moves.paneOf(pty) !== null)
    )
  }
}
