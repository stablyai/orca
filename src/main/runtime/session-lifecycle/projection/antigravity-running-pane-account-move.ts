import { OrcaRuntimeWithClaudeRunningPaneAccountMove } from './claude-running-pane-account-move'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import type { ClaudeHostRunningSessionsMove } from '../../../../shared/agent-accounts/managed-account-types'
import type {
  AntigravityAccountSelectResult,
  AntigravityAccountSelectionChange
} from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** No saved account was selected as the terminal started, so agy ran on the login it held. */
const NO_ACCOUNT = ''

type AgyTerminal = {
  pty: RuntimePtyWorktreeRecord
  /** Null when no hook or record named its conversation: a restart starts a new one. */
  session: AgentProviderSessionMetadata | null
  /** The saved account it runs on. */
  account: string
}

/** The account one agy invocation runs on, and the conversation that invocation reported. */
type AgyTerminalNote = { account: string; conversationId: string | null; exit: () => void }

export type AntigravityHostSwitch = {
  from: string | null
  /** Null preserves terminal ownership while a native write is still unverified. */
  to: string | null
  /** The window that switched restarts the terminals it shows; the host only lists them. */
  movesRunningSessions?: true
  /** The switching client's choice; absent, this host's setting decides. */
  runningSessions?: ClaudeAccountSwitchRunningSessions
  keepRunning?: true
  /** True when repairing drift on the already-selected account; unnoted terminals stay on `to` when `from` is a saved account. */
  repair?: true
}

export type AntigravityUnheldTerminalsMove = {
  previousAccountId: string | null
  accountId: string
  /** Terminals the window listed but shows no pane for. */
  ptyIds: readonly string[]
  runningSessions: ClaudeAccountSwitchRunningSessions
}

/** agy keeps one login per host, so a switch leaves every agy already running in a terminal on the
 *  previous account until it restarts. A window restarts the ones it shows; the host restarts the
 *  rest, and all of them when it has no window. */
export abstract class OrcaRuntimeWithAntigravityRunningPaneAccountMove extends OrcaRuntimeWithClaudeRunningPaneAccountMove {
  /** The account each live agy terminal runs on, noted at every switch its invocation outlived. */
  protected readonly agyTerminalNotes = new Map<string, AgyTerminalNote>()
  protected agyPanePlans: Promise<unknown> = Promise.resolve()
  private agyPaneRestarts: Promise<unknown> = Promise.resolve()
  /** The last switch that left terminals here running under Ask, for its answer. */
  private askedAgyMove: { from: string; to: string; ptyIds?: ReadonlySet<string> } | undefined

  /** After agy's login switched to `to`: what happens to the host's terminals still running agy. */
  onAntigravityAccountSwitched(
    change: AntigravityHostSwitch
  ): Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>> {
    return this.planAgy(() => this.planAgyPaneMove(change), {})
  }

  /** The window's switch left these terminals, which it shows no pane for, to the host. */
  moveUnheldAntigravityTerminals(
    move: AntigravityUnheldTerminalsMove
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.planAgy(async () => {
      // A later switch replaced this one: its own listing covers these terminals.
      if (AGY_HOST_SELECTION.current() !== move.accountId) {
        return undefined
      }
      const ptyIds = new Set(move.ptyIds)
      // A terminal started since the switch launched on the account selected now.
      const off = (await this.listAgyTerminals(move.accountId)).filter(
        (terminal) => ptyIds.has(terminal.pty.ptyId) && terminal.account !== move.accountId
      )
      return this.moveAgyTerminals(off, {
        from: move.previousAccountId ?? NO_ACCOUNT,
        to: move.accountId,
        policy: move.runningSessions,
        ptyIds
      })
    }, undefined)
  }

  /** Answers the Ask a switch to `accountId` left open, unless a later switch replaced it. */
  answerAntigravityAsk(accountId: string): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.planAgy(async () => {
      const asked = this.askedAgyMove
      if (!asked || asked.to !== accountId || AGY_HOST_SELECTION.current() !== accountId) {
        return undefined
      }
      this.askedAgyMove = undefined
      const left = (await this.listAgyTerminals(accountId)).filter(
        (terminal) =>
          AGY_HOST_SELECTION.matchesMoveFrom(terminal.account, asked.from) &&
          (!asked.ptyIds || asked.ptyIds.has(terminal.pty.ptyId))
      )
      return this.restartAgyTerminals(left)
    }, undefined)
  }

  /** The terminal's command finished or the terminal exited: a later agy there launches on the
   *  account selected then. */
  protected forgetAgyInvocation(ptyId: string): void {
    const noted = this.agyTerminalNotes.get(ptyId)
    if (noted) {
      this.agyTerminalNotes.delete(ptyId)
      noted.exit()
    }
  }

  /** One plan at a time, in switch order; a failed plan never fails the switch, already saved. */
  private planAgy<T>(plan: () => Promise<T>, fallback: T): Promise<T> {
    const planned = this.agyPanePlans.then(plan).catch((error: unknown) => {
      console.warn('[runtime] could not plan moving running agy terminals', error)
      return fallback
    })
    this.agyPanePlans = planned
    return planned
  }

  private async planAgyPaneMove(change: AntigravityHostSwitch) {
    if (change.to !== null) {
      this.askedAgyMove = undefined
    }
    const from = change.from ?? NO_ACCOUNT
    const unnoted = change.repair && change.from !== null && change.to !== null ? change.to : from
    const terminals = await this.listAgyTerminals(unnoted, change.keepRunning)
    if (change.to === null) {
      return {}
    }
    const off = terminals.filter(({ account }) => account !== change.to)
    // Sent even when empty: a window's open question about an earlier switch is answered by this one.
    const runningTerminals: AntigravityAccountSelectionChange = {
      previousAccountId: change.from,
      accountId: change.to,
      terminals: off.map(({ pty, account }) => ({
        ptyId: pty.ptyId,
        accountId: AGY_HOST_SELECTION.terminalAccountIdForMove(account, change.from)
      })),
      accountEmails: AGY_HOST_SELECTION.labelsFor([from, change.to, ...off.map((t) => t.account)]),
      ...(change.keepRunning ? { keepRunning: true } : {})
    }
    if (change.movesRunningSessions) {
      return { runningTerminals }
    }
    if (this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      this.notifier?.accountSelectedElsewhere?.('antigravity', runningTerminals)
      return {}
    }
    // The switching client's choice wins: this host's own setting is one no paired desktop edits.
    const policy =
      (change.keepRunning ? 'keep' : change.runningSessions) ??
      this.store?.getSettings().antigravityAccountSwitchRunningSessions ??
      'ask'
    const runningSessions = this.moveAgyTerminals(off, { from, to: change.to, policy })
    return runningSessions ? { runningSessions } : {}
  }

  /** As in a window, only the terminals on the account just left move; others were kept on theirs. */
  private moveAgyTerminals(
    terminals: readonly AgyTerminal[],
    move: {
      from: string
      to: string
      policy: ClaudeAccountSwitchRunningSessions
      ptyIds?: ReadonlySet<string>
    }
  ): ClaudeHostRunningSessionsMove | undefined {
    const onPrevious = terminals.filter((terminal) =>
      AGY_HOST_SELECTION.matchesMoveFrom(terminal.account, move.from)
    )
    if (move.policy === 'keep' || onPrevious.length === 0) {
      return undefined
    }
    if (move.policy === 'restart') {
      return this.restartAgyTerminals(onPrevious)
    }
    // Nobody here can answer Ask, and a restart stops a turn mid-work: only an explicit choice does that.
    const canRestart = onPrevious.filter(this.canRestartAgy).length
    const { from, to, ptyIds } = move
    if (canRestart > 0) {
      this.askedAgyMove = { from, to, ...(ptyIds ? { ptyIds } : {}) }
    }
    return {
      restarting: 0,
      notMoved: onPrevious.length,
      ...(canRestart > 0 ? { canRestart } : {})
    }
  }

  /** Restarts each terminal one at a time, resuming its conversation or starting a new one when
   *  none is known; says what it did. */
  private restartAgyTerminals(terminals: readonly AgyTerminal[]): ClaudeHostRunningSessionsMove {
    const restart = terminals.filter(this.canRestartAgy)
    const fresh = restart.filter((terminal) => terminal.session === null).length
    // Why not awaited by the switch: each stop can take seconds, past the client's timeout.
    this.agyPaneRestarts = this.agyPaneRestarts
      .then(async () => {
        for (const { pty, session } of restart) {
          await this.restartAgyTerminal(pty.ptyId, session)
        }
      })
      .catch((error: unknown) =>
        console.warn('[runtime] could not move running agy terminals', error)
      )
    return {
      restarting: restart.length,
      notMoved: terminals.length - restart.length,
      ...(fresh > 0 ? { fresh } : {})
    }
  }

  private canRestartAgy = ({ pty }: AgyTerminal) => this.restartRefusalBeforeStop(pty) === null

  private async restartAgyTerminal(ptyId: string, session: AgentProviderSessionMetadata | null) {
    try {
      const result = await this.restartAgentPaneInPlace(
        ptyId,
        { agent: 'antigravity', providerSession: session },
        () => this.agyTerminalStillMoves(ptyId, session)
      )
      if (result.ok) {
        this.forgetAgyInvocation(ptyId)
      } else {
        console.warn('[runtime] an agy terminal did not move to the selected account', {
          ptyId,
          reason: result.reason
        })
      }
    } catch (error) {
      console.warn('[runtime] could not move a running agy terminal', { ptyId, error })
    }
  }

  /** Last before the stop: earlier restarts take seconds, in which the pane can leave agy, start
   *  another conversation, or a later switch can bring the host back to its account. */
  private async agyTerminalStillMoves(
    ptyId: string,
    session: AgentProviderSessionMetadata | null
  ): Promise<boolean> {
    const pty = this.ptysById.get(ptyId)
    const terminal = pty?.connected ? this.agyTerminalOf(pty) : null
    const selected = AGY_HOST_SELECTION.current()
    const noted = this.agyTerminalNotes.get(ptyId)
    if (
      !terminal ||
      (terminal.session?.id ?? null) !== (session?.id ?? null) ||
      selected === null ||
      !noted ||
      noted.account === selected
    ) {
      return false
    }
    const paneKey = this.paneOfPty(terminal.pty).paneKey
    return (
      !(paneKey && (await agyTerminalIsForeign(paneKey))) && (await this.agyInFront(ptyId)) === true
    )
  }

  /** The host's own terminals with agy in front, each with the account it runs on: the one noted at
   *  an earlier switch its invocation outlived, else `unnoted` (the account selected as it started).
   *  Read one at a time, since a fresh foreground read can scan the whole process table. */
  private async listAgyTerminals(unnoted: string, keepRunning?: true): Promise<AgyTerminal[]> {
    for (const ptyId of this.agyTerminalNotes.keys()) {
      if (!this.ptysById.get(ptyId)?.connected) {
        this.forgetAgyInvocation(ptyId)
      }
    }
    const listed: AgyTerminal[] = []
    for (const { pty, session } of this.listLiveAgyTerminals()) {
      const paneKey = this.paneOfPty(pty).paneKey
      // A terminal whose agy reads another home's or store's login keeps it across every switch.
      const running =
        !(paneKey && (await agyTerminalIsForeign(paneKey))) &&
        (keepRunning
          ? (pty.launchAgent ?? pty.foregroundAgent) === 'antigravity' || 'unchecked'
          : await this.agyInFront(pty.ptyId))
      if (running === false) {
        this.forgetAgyInvocation(pty.ptyId)
      }
      // An unreadable foreground keeps its note for the next switch, but nothing moves blind.
      if (running !== true) {
        continue
      }
      const conversationId = session?.id ?? null
      const noted = this.agyTerminalNotes.get(pty.ptyId)
      // Another conversation is a later invocation, which launched on the account selected then.
      const sameInvocation =
        noted !== undefined &&
        (noted.conversationId === null ||
          conversationId === null ||
          noted.conversationId === conversationId)
      const account = sameInvocation ? noted.account : unnoted
      if (!sameInvocation) {
        noted?.exit()
      }
      this.agyTerminalNotes.set(pty.ptyId, {
        account,
        conversationId: conversationId ?? noted?.conversationId ?? null,
        exit: sameInvocation && noted ? noted.exit : AGY_HOST_SELECTION.track(account)
      })
      listed.push({ pty, session, account })
    }
    return listed
  }

  /** Whether agy is in front: a shell there (from the cached name) needs no fresh process scan. */
  protected async agyInFront(ptyId: string): Promise<boolean | 'unchecked' | 'team'> {
    const name = await this.ptyController?.getForegroundProcess(ptyId).catch(() => null)
    return name && isShellProcess(name.replace(/^-/, ''))
      ? false
      : readAgentPaneForeground(this.ptyController, ptyId, 'antigravity')
  }

  protected listLiveAgyTerminals(): Omit<AgyTerminal, 'account'>[] {
    const terminals: Omit<AgyTerminal, 'account'>[] = []
    for (const pty of this.ptysById.values()) {
      const terminal = pty.connected ? this.agyTerminalOf(pty) : null
      if (terminal) {
        terminals.push(terminal)
      }
    }
    return terminals
  }

  protected agyTerminalOf(pty: RuntimePtyWorktreeRecord): Omit<AgyTerminal, 'account'> | null {
    const recorded = this.paneOfPty(pty).paneKey
    // SSH relay, other servers' and WSL terminals keep their own agy logins.
    if (pty.connectionId !== null || isRemoteRuntimePtyId(pty.ptyId) || pty.isWsl || !recorded) {
      return null
    }
    const row = this.getAgentStatusRowsForPane(recorded).find((c) => c.agentType === 'antigravity')
    if (row?.structuredHost) {
      return null
    }
    const record = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[recorded]
    const session =
      normalizeAgentProviderSession(row?.providerSession) ??
      normalizeAgentProviderSession(
        record?.agent === 'antigravity' ? record.providerSession : undefined
      )
    const isAgy =
      row || session || pty.launchAgent === 'antigravity' || pty.foregroundAgent === 'antigravity'
    return isAgy ? { pty, session: session ?? null } : null
  }
}
