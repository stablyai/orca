import type { AutomaticSwitchTerminalAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { detectAntigravityTerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit-detect'
import { OrcaRuntimeWithClaudeAccountSwitchWindowNotice } from './claude-account-switch-window-notice'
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
  session: AgentProviderSessionMetadata | null
  account: string
  limitedPaneKey?: string
}
type AgyTerminalNote = {
  account: string
  conversationId: string | null
  exit: () => void
  inferred?: true
}

export type AntigravityHostSwitch = {
  from: string | null
  /** Null preserves terminal ownership while a native write is still unverified. */
  to: string | null
  /** The window that switched restarts the terminals it shows; the host only lists them. */
  movesRunningSessions?: true
  /** The switching client's choice; absent, this host's setting decides. */
  runningSessions?: ClaudeAccountSwitchRunningSessions
  keepRunning?: true
  recoverLimited?: AutomaticSwitchTerminalAdapter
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
export abstract class OrcaRuntimeWithAntigravityRunningPaneAccountMove extends OrcaRuntimeWithClaudeAccountSwitchWindowNotice {
  /** The account each live agy terminal runs on, noted at every switch its invocation outlived. */
  protected readonly agyTerminalNotes = new Map<string, AgyTerminalNote>()
  protected agyPanePlans: Promise<unknown> = Promise.resolve()
  private agyPaneRestarts: Promise<unknown> = Promise.resolve()
  /** The last switch that left terminals here running under Ask, for its answer. */
  private askedAgyMove: { from: string; to: string; ptyIds?: ReadonlySet<string> } | undefined

  onAntigravityAccountSwitched = (
    change: AntigravityHostSwitch
  ): Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>> =>
    this.planAgy(() => this.planAgyPaneMove(change), {})

  /** The window's switch left these terminals, which it shows no pane for, to the host. */
  moveUnheldAntigravityTerminals(
    move: AntigravityUnheldTerminalsMove
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.planAgy(async () => {
      if (AGY_HOST_SELECTION.current() !== move.accountId) {
        return undefined
      }
      const ptyIds = new Set(move.ptyIds)
      const off = (await this.listAgyTerminals(move.accountId)).filter(
        (t) => ptyIds.has(t.pty.ptyId) && t.account !== move.accountId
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
      return this.restartAgyTerminals(
        (await this.listAgyTerminals(accountId)).filter(
          (t) =>
            AGY_HOST_SELECTION.matchesMoveFrom(t.account, asked.from) &&
            (!asked.ptyIds || asked.ptyIds.has(t.pty.ptyId))
        )
      )
    }, undefined)
  }

  /** Records the saved account a freshly spawned agy terminal launched on. */
  noteAntigravityTerminalLaunched(
    ptyId: string,
    account: string,
    conversationId: string | null = null
  ): void {
    this.forgetAgyInvocation(ptyId)
    this.agyTerminalNotes.set(ptyId, {
      account,
      conversationId,
      exit: AGY_HOST_SELECTION.track(account, { markDrifting: false })
    })
  }

  protected forgetAgyInvocation(ptyId: string): void {
    const noted = this.agyTerminalNotes.get(ptyId)
    if (noted) {
      this.agyTerminalNotes.delete(ptyId)
      noted.exit()
    }
  }

  /** One plan at a time, in switch order; a failed plan never fails the switch, already saved. */
  private planAgy<T>(plan: () => Promise<T>, fallback: T): Promise<T> {
    return (this.agyPanePlans = this.agyPanePlans.then(plan).catch((error: unknown) => {
      console.warn('[runtime] could not plan moving running agy terminals', error)
      return fallback
    }))
  }

  private async planAgyPaneMove(change: AntigravityHostSwitch) {
    this.askedAgyMove = change.to !== null ? undefined : this.askedAgyMove
    const from = change.from ?? NO_ACCOUNT
    const unnoted = change.repair && change.from !== null && change.to !== null ? change.to : from
    const terminals = await this.listAgyTerminals(unnoted, change.keepRunning)
    if (change.to === null) {
      return {}
    }
    const off = terminals.filter(({ account }) => account !== change.to)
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
    const policy =
      (change.keepRunning ? 'keep' : change.runningSessions) ??
      this.store?.getSettings().antigravityAccountSwitchRunningSessions ??
      'ask'
    const agy = policy === 'restart' ? change.recoverLimited : undefined
    await agy?.warm?.()
    const panes = off.filter(({ limitedPaneKey: paneKey, pty, session }) => {
      const source = paneKey && agy?.paneAccount({ agent: 'antigravity', paneKey, pty, session })
      return source === undefined || source === change.to
    })
    const runningSessions = this.moveAgyTerminals(panes, { from, to: change.to, policy })
    return runningSessions ? { runningSessions } : {}
  }

  private moveAgyTerminals(
    terminals: readonly AgyTerminal[],
    move: NonNullable<typeof this.askedAgyMove> & { policy: ClaudeAccountSwitchRunningSessions }
  ): ClaudeHostRunningSessionsMove | undefined {
    const onPrevious = terminals.filter((t) =>
      AGY_HOST_SELECTION.matchesMoveFrom(t.account, move.from)
    )
    if (move.policy === 'keep' || onPrevious.length === 0) {
      return undefined
    }
    if (move.policy === 'restart') {
      return this.restartAgyTerminals(onPrevious)
    }
    const canRestart = onPrevious.filter(this.canRestartAgy).length
    this.askedAgyMove =
      canRestart > 0
        ? { from: move.from, to: move.to, ...(move.ptyIds ? { ptyIds: move.ptyIds } : {}) }
        : this.askedAgyMove
    return { restarting: 0, notMoved: onPrevious.length, ...(canRestart > 0 ? { canRestart } : {}) }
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
      const r = await this.restartAgentPaneInPlace(
        ptyId,
        { agent: 'antigravity', providerSession: session },
        () => this.agyTerminalStillMoves(ptyId, session)
      )
      if (r.ok) {
        this.forgetAgyInvocation(ptyId)
        return
      }
      console.warn('[runtime] an agy terminal did not move to the selected account', {
        ptyId,
        reason: r.reason
      })
    } catch (error) {
      console.warn('[runtime] could not move a running agy terminal', { ptyId, error })
    }
  }

  private async agyTerminalStillMoves(ptyId: string, session: AgentProviderSessionMetadata | null) {
    const pty = this.ptysById.get(ptyId)
    const terminal = pty?.connected ? this.agyTerminalOf(pty) : null
    const selected = AGY_HOST_SELECTION.current()
    const noted = this.agyTerminalNotes.get(ptyId)
    const paneKey = terminal ? this.paneOfPty(terminal.pty).paneKey : null
    return Boolean(
      terminal &&
      (terminal.session?.id ?? null) === (session?.id ?? null) &&
      selected &&
      noted &&
      noted.account !== selected &&
      !(paneKey && (await agyTerminalIsForeign(paneKey))) &&
      (await this.agyInFront(ptyId)) === true
    )
  }

  /** The host's own terminals with agy in front, each with the account it runs on: the one noted at
   *  an earlier switch its invocation outlived, else `unnoted` (the account selected as it started).
   *  Read one at a time, since a fresh foreground read can scan the whole process table. */
  private async listAgyTerminals(unnoted: string, keepRunning?: true): Promise<AgyTerminal[]> {
    this.agyTerminalNotes.forEach(
      (_, id) => !this.ptysById.get(id)?.connected && this.forgetAgyInvocation(id)
    )
    const listed: AgyTerminal[] = []
    for (const pty of this.snapshotAgyHostPtys()) {
      const terminal = pty.connected ? this.agyTerminalOf(pty) : null
      const paneKey = terminal ? this.paneOfPty(pty).paneKey : null
      const running =
        terminal &&
        !(paneKey && (await agyTerminalIsForeign(paneKey))) &&
        (keepRunning
          ? (pty.launchAgent ?? pty.foregroundAgent) === 'antigravity' || 'unchecked'
          : await this.agyInFront(pty.ptyId))
      if (running === false) {
        this.forgetAgyInvocation(pty.ptyId)
      }
      if (!terminal || running !== true) {
        continue
      }
      const conversationId = terminal.session?.id ?? null
      const noted = this.agyTerminalNotes.get(pty.ptyId)
      const sameInvocation = Boolean(
        noted &&
        (!noted.conversationId || !conversationId || noted.conversationId === conversationId)
      )
      const account = sameInvocation ? noted!.account : unnoted
      const exit =
        sameInvocation && noted ? noted.exit : (noted?.exit(), AGY_HOST_SELECTION.track(account))
      this.agyTerminalNotes.set(pty.ptyId, {
        account,
        conversationId: conversationId ?? noted?.conversationId ?? null,
        exit,
        ...(!sameInvocation || noted?.inferred ? { inferred: true as const } : {})
      })
      listed.push({ ...terminal, account })
    }
    return listed
  }

  protected agyInFront = async (ptyId: string): Promise<boolean | 'unchecked' | 'team'> => {
    const name = await this.ptyController?.getForegroundProcess(ptyId).catch(() => null)
    return name && isShellProcess(name.replace(/^-/, ''))
      ? false
      : readAgentPaneForeground(this.ptyController, ptyId, 'antigravity')
  }

  protected snapshotAgyHostPtys = () => Array.from(this.ptysById.values())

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
    const rec = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[recorded]
    const session =
      normalizeAgentProviderSession(row?.providerSession) ??
      normalizeAgentProviderSession(
        rec?.agent === 'antigravity' ? rec.providerSession : undefined
      ) ??
      null
    const limit = session && row && detectAntigravityTerminalUsageLimit(row, Date.now())
    const running = row || session || [pty.launchAgent, pty.foregroundAgent].includes('antigravity')
    const limitedPaneKey = limit && !limit.cause ? recorded : undefined
    return running ? { pty, session, limitedPaneKey } : null
  }
}
