import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { detectAntigravityTerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit-detect'
import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import type {
  AgyTerminal,
  AgyTerminalNote,
  AntigravityHostSwitch,
  AntigravityUnheldTerminalsMove
} from './antigravity-running-pane-move-types'
import { LimitedAgyTerminalMove, limitedAgyTerminals } from './antigravity-limited-terminal-move'
import { continueAgyTerminalNote } from './antigravity-terminal-note'
import { agyTerminalIsForeign } from '../../../antigravity/credentials/agy-terminal-authority'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import type { ClaudeHostRunningSessionsMove } from '../../../../shared/agent-accounts/managed-account-types'
import type {
  AntigravityAccountSelectResult,
  AntigravityAccountSelectionChange
} from '../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

type MoveAdds<Field extends keyof ClaudeHostRunningSessionsMove> = AddedReplyField<
  ClaudeHostRunningSessionsMove,
  Field
>

/** No saved account was selected as the terminal started, so agy ran on the login it held. */
const NO_ACCOUNT = ''

export type AntigravityRunningPaneMovesHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  hasNoWindow(): boolean
  tellWindow(change: AntigravityAccountSelectionChange): void
  tellWindowPaneHeld?(ptyId: string, worktreeId: string): void
  /** False while a worker in the pane must not be interrupted. */
  mayRestartWorker(pane: AutomaticSwitchTerminalPane): boolean
}

/** agy keeps one login per host, so a switch leaves every agy already running in a terminal on the
 *  previous account until it restarts. A window restarts the ones it shows; the host restarts the
 *  rest, and all of them when it has no window. */
export class AntigravityRunningPaneMoves {
  /** The account each live agy terminal runs on, noted at every switch its invocation outlived. */
  readonly terminalNotes = new Map<string, AgyTerminalNote>()
  /** Terminals held for an open prompt editor, so the next switch still picks them up after close. */
  private readonly editorHeldPtyIds = new Set<string>()
  plans: Promise<unknown> = Promise.resolve()
  private restartQueue: Promise<unknown> = Promise.resolve()
  /** The last switch that left terminals here running under Ask, for its answer. */
  private askedMove: { from: string; to: string; ptyIds?: ReadonlySet<string> } | undefined
  private readonly limitedMove = new LimitedAgyTerminalMove({
    canRestart: (terminal, pane) => this.canRestart(terminal) && this.host.mayRestartWorker(pane),
    isStillRunning: (ptyId) =>
      this.terminalNotes.has(ptyId) && this.panes.ptys.get(ptyId)?.connected === true,
    restart: (terminals, wanted) =>
      this.plan(async () => this.restartTerminals(terminals(), wanted, true), undefined)
  })

  constructor(
    private readonly panes: RunningAgentPanes,
    private readonly restarts: AgentPaneRestarts,
    private readonly host: AntigravityRunningPaneMovesHost
  ) {}

  move(
    change: AntigravityHostSwitch
  ): Promise<Pick<AntigravityAccountSelectResult, 'runningTerminals' | 'runningSessions'>> {
    return this.plan(() => this.planMove(change), {})
  }

  /** The window's switch left these terminals, which it shows no pane for, to the host. */
  moveUnheld(
    move: AntigravityUnheldTerminalsMove
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.plan(async () => {
      if (AGY_HOST_SELECTION.current() !== move.accountId) {
        return undefined
      }
      const ptyIds = new Set(move.ptyIds)
      const off = (await this.listTerminals(move.accountId)).filter(
        (t) => ptyIds.has(t.pty.ptyId) && t.account !== move.accountId
      )
      return this.moveTerminals(off, {
        from: move.previousAccountId ?? NO_ACCOUNT,
        to: move.accountId,
        policy: move.runningSessions,
        ptyIds
      })
    }, undefined)
  }

  /** Answers the Ask a switch to `accountId` left open, unless a later switch replaced it. */
  answerAsk(accountId: string): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.plan(async () => {
      const asked = this.askedMove
      if (!asked || asked.to !== accountId || AGY_HOST_SELECTION.current() !== accountId) {
        return undefined
      }
      this.askedMove = undefined
      return this.restartTerminals(
        (await this.listTerminals(accountId)).filter(
          (t) =>
            AGY_HOST_SELECTION.matchesMoveFrom(t.account, asked.from) &&
            (!asked.ptyIds || asked.ptyIds.has(t.pty.ptyId))
        )
      )
    }, undefined)
  }

  /** Records the saved account a freshly spawned agy terminal launched on. */
  noteLaunched(ptyId: string, account: string, conversationId: string | null = null): void {
    this.forget(ptyId)
    this.terminalNotes.set(ptyId, {
      account,
      conversationId,
      exit: AGY_HOST_SELECTION.track(account, { markDrifting: false })
    })
  }

  forget(ptyId: string): void {
    this.editorHeldPtyIds.delete(ptyId)
    const noted = this.terminalNotes.get(ptyId)
    if (noted) {
      this.terminalNotes.delete(ptyId)
      noted.exit()
    }
  }

  /** One plan at a time, in switch order; a failed plan never fails the switch, already saved. */
  private plan<T>(plan: () => Promise<T>, fallback: T): Promise<T> {
    return (this.plans = this.plans.then(plan).catch((error: unknown) => {
      console.warn('[runtime] could not plan moving running agy terminals', error)
      return fallback
    }))
  }

  private async planMove(change: AntigravityHostSwitch) {
    this.askedMove = change.to !== null ? undefined : this.askedMove
    const from = change.from ?? NO_ACCOUNT
    const unnoted = change.repair && change.from !== null && change.to !== null ? change.to : from
    const terminals = await this.listTerminals(unnoted, change.keepRunning)
    if (change.to === null) {
      return {}
    }
    // An automatic switch leaves what a person's earlier Restart still owes.
    const carried = change.keepRunning ? undefined : this.limitedMove.supersede()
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
    if (!this.host.hasNoWindow()) {
      this.host.tellWindow(runningTerminals)
      return {}
    }
    const policy =
      (change.keepRunning ? 'keep' : change.runningSessions) ??
      this.host.getSettings()?.antigravityAccountSwitchRunningSessions ??
      'ask'
    const recovery = policy === 'restart' ? change.recoverLimited : undefined
    const limited = recovery && (await limitedAgyTerminals(recovery, off, change.to))
    const ordinary = limited ? off.filter((terminal) => !limited.has(terminal)) : off
    const moved = await this.moveTerminals(ordinary, { from, to: change.to, policy }, carried)
    const owed = [...(limited ?? [])].filter(
      (t) =>
        AGY_HOST_SELECTION.matchesMoveFrom(t.account, from) ||
        this.editorHeldPtyIds.has(t.pty.ptyId) ||
        carried?.has(t.pty.ptyId)
    )
    const runningSessions = recovery ? this.limitedMove.leaveTo(recovery, owed, moved) : moved
    return runningSessions ? { runningSessions } : {}
  }

  private async moveTerminals(
    terminals: readonly AgyTerminal[],
    move: NonNullable<typeof this.askedMove> & { policy: ClaudeAccountSwitchRunningSessions },
    carried?: ReadonlySet<string>
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    const onPrevious = terminals.filter(
      (t) =>
        AGY_HOST_SELECTION.matchesMoveFrom(t.account, move.from) ||
        this.editorHeldPtyIds.has(t.pty.ptyId) ||
        (move.policy === 'restart' && carried?.has(t.pty.ptyId))
    )
    if (move.policy === 'keep') {
      this.editorHeldPtyIds.clear()
      return undefined
    }
    if (onPrevious.length === 0) {
      return undefined
    }
    if (move.policy === 'restart') {
      return this.restartTerminals(onPrevious)
    }
    const canRestart = onPrevious.filter(this.canRestart).length
    this.askedMove =
      canRestart > 0
        ? { from: move.from, to: move.to, ...(move.ptyIds ? { ptyIds: move.ptyIds } : {}) }
        : this.askedMove
    return {
      restarting: 0,
      notMoved: onPrevious.length,
      ...(canRestart > 0 ? ({ canRestart } satisfies MoveAdds<'canRestart'>) : {})
    }
  }

  /** Restarts each terminal one at a time, resuming its conversation or starting a new one when
   *  none is known; says what it did. */
  private async restartTerminals(
    terminals: readonly AgyTerminal[],
    wanted = () => true,
    keepsUnsentText = false
  ): Promise<ClaudeHostRunningSessionsMove> {
    const checkedAt = Date.now()
    const restart: AgyTerminal[] = []
    for (const terminal of terminals) {
      if (!this.canRestart(terminal)) {
        continue
      }
      if (await this.restarts.isPromptEditorOpen?.(terminal.pty.ptyId, checkedAt)) {
        this.editorHeldPtyIds.add(terminal.pty.ptyId)
        this.host.tellWindowPaneHeld?.(terminal.pty.ptyId, terminal.pty.worktreeId)
        continue
      }
      this.editorHeldPtyIds.delete(terminal.pty.ptyId)
      restart.push(terminal)
    }
    const fresh = restart.filter((terminal) => terminal.session === null).length
    // Why not awaited by the switch: each stop can take seconds, past the client's timeout.
    this.restartQueue = this.restartQueue
      .then(async () => {
        for (const { pty, session } of restart) {
          await this.restartTerminal(pty, session, wanted, keepsUnsentText, checkedAt)
        }
      })
      .catch((error: unknown) =>
        console.warn('[runtime] could not move running agy terminals', error)
      )
    return {
      restarting: restart.length,
      notMoved: terminals.length - restart.length,
      ...(fresh > 0 ? ({ fresh } satisfies MoveAdds<'fresh'>) : {})
    }
  }

  private canRestart = ({ pty }: AgyTerminal) => this.restarts.refusalBeforeStop(pty) === null

  private async restartTerminal(
    pty: RuntimePtyWorktreeRecord,
    session: AgentProviderSessionMetadata | null,
    wanted = () => true,
    keepsUnsentText = false,
    editorCheckedAt?: number
  ) {
    const { ptyId, worktreeId } = pty
    try {
      const r = await this.restarts.restart(
        ptyId,
        {
          agent: 'antigravity',
          providerSession: session,
          ...(editorCheckedAt !== undefined ? { editorCheckedAt } : {})
        },
        async () =>
          (await this.stillMoves(ptyId, session)) &&
          !(keepsUnsentText && (await this.restarts.readUnsentText(ptyId)) === true),
        () => wanted() && !(keepsUnsentText && this.restarts.composerHoldsUnsentText(ptyId))
      )
      if (r.ok) {
        this.forget(ptyId)
        return
      }
      if (r.reason === 'unsent_input') {
        this.editorHeldPtyIds.add(ptyId)
        this.host.tellWindowPaneHeld?.(ptyId, worktreeId)
      }
      console.warn('[runtime] an agy terminal did not move to the selected account', {
        ptyId,
        reason: r.reason
      })
    } catch (error) {
      console.warn('[runtime] could not move a running agy terminal', { ptyId, error })
    }
  }

  private async stillMoves(ptyId: string, session: AgentProviderSessionMetadata | null) {
    const pty = this.panes.ptys.get(ptyId)
    const terminal = pty?.connected ? this.terminalOf(pty) : null
    const selected = AGY_HOST_SELECTION.current()
    const noted = this.terminalNotes.get(ptyId)
    const paneKey = terminal ? this.panes.paneKeyOf(terminal.pty) : null
    return Boolean(
      terminal &&
      (terminal.session?.id ?? null) === (session?.id ?? null) &&
      selected &&
      noted &&
      noted.account !== selected &&
      !(paneKey && (await agyTerminalIsForeign(paneKey))) &&
      (await this.isInFront(ptyId, this.panes.restartRead)) === true
    )
  }

  /** The host's own terminals with agy in front, each with the account it runs on: the one noted at
   *  an earlier switch its invocation outlived, else `unnoted` (the account selected as it started).
   *  Bound process scans when several terminals switch together. */
  private async listTerminals(unnoted: string, keepRunning?: true): Promise<AgyTerminal[]> {
    this.terminalNotes.forEach((_, id) => !this.panes.ptys.get(id)?.connected && this.forget(id))
    const listed = await mapWithConcurrency(this.snapshotHostPtys(), 4, async (pty) => {
      const terminal = pty.connected ? this.terminalOf(pty) : null
      const paneKey = terminal ? this.panes.paneKeyOf(pty) : null
      const running =
        terminal &&
        !(paneKey && (await agyTerminalIsForeign(paneKey))) &&
        (keepRunning
          ? (pty.launchAgent ?? pty.foregroundAgent) === 'antigravity' || 'unchecked'
          : await this.isInFront(pty.ptyId, this.panes.restartRead))
      if (running === false || running === 'tmux') {
        this.forget(pty.ptyId)
      }
      if (!terminal || running !== true) {
        return null
      }
      const noted = this.terminalNotes.get(pty.ptyId)
      const note = continueAgyTerminalNote(noted, terminal.session?.id ?? null, unnoted)
      this.terminalNotes.set(pty.ptyId, note)
      return { ...terminal, account: note.account }
    })
    return listed.filter((terminal) => terminal !== null)
  }

  async isInFront(
    ptyId: string,
    move?: 'initial' | 'retry'
  ): ReturnType<RunningAgentPanes['readForeground']> {
    return this.panes.readForeground(ptyId, 'antigravity', move)
  }

  snapshotHostPtys = () => Array.from(this.panes.ptys.values())

  terminalOf(pty: RuntimePtyWorktreeRecord): Omit<AgyTerminal, 'account'> | null {
    const recorded = this.panes.paneKeyOf(pty)
    // SSH relay, other servers' and WSL terminals keep their own agy logins.
    if (pty.connectionId !== null || isRemoteRuntimePtyId(pty.ptyId) || pty.isWsl || !recorded) {
      return null
    }
    const row = this.panes.statusRowsOf(recorded).find((c) => c.agentType === 'antigravity')
    if (row?.structuredHost) {
      return null
    }
    const rec = this.panes.savedSessionOf(pty, recorded)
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
