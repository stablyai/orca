import { manualAccountMovesEnabled } from '../../agent-session/launch/structured-agent-account-route'
import {
  conversationAgentOf,
  customAgentKeepsOwnClaudeLogin,
  launchConfigNamedByStatus
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { AgentPaneRestarts, RunningAgentPanes } from './running-agent-panes'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  claudeLaunchAccountId,
  isClaudePaneOnAccount,
  type ClaudeHostSelectionChange
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  answeredClaudeMove,
  buildClaudeHostMoveSummary,
  claudeHostAccountSwitch,
  countClaudeSessionHolders,
  resolveHostClaudePaneFolder,
  type AskedClaudeMove,
  type ClaudePane,
  type ClaudePaneRestart,
  type RestartedClaudePane
} from './claude-host-account-switch'
import type {
  ClaudeHostRunningSessionsMove,
  ClaudeRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

type ClaudeSwitchPolicy = NonNullable<ClaudeHostSelectionChange['runningSessions']>

export type ClaudeRunningPaneMovesHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']> | undefined
  updateSettings?: RuntimeStore['updateSettings']
  getAccounts(): ClaudeRateLimitAccountsState
  tellWindowPaneHeld(ptyId: string, worktreeId: string): void
}

/** The host moves its own running Claude terminals when its account switches: all of them on a host
 *  with no window (serve, orcad), and on a desktop the ones its window doesn't hold. */
export class ClaudeRunningPaneMoves {
  private plans: Promise<unknown> = Promise.resolve()
  private restartQueue: Promise<unknown> = Promise.resolve()
  /** Panes queued or mid-restart; their new terminal takes whatever account is selected then. */
  private readonly restartingPanes = new Set<string>()
  /** Panes this host restarted, until their own status row names the conversation again. */
  readonly restartedPanes = new Map<string, RestartedClaudePane>()
  /** Bumped by every switch, so a restart can tell its spawn may have read another selection. */
  selectionEpoch = 0
  /** The last switch that left panes running under Ask, for its answer to restart them. */
  private askedMove: AskedClaudeMove | undefined
  /** Counts the switches that moved the host's account: a plan from before the latest opens no Ask. */
  private hostSwitches = 0
  /** Whether the latest host switch chose Keep, so waiting and mid-restart panes stay put. */
  private latestHostSwitchKeeps = false

  constructor(
    private readonly panes: RunningAgentPanes,
    private readonly restarts: AgentPaneRestarts,
    private readonly host: ClaudeRunningPaneMovesHost
  ) {}

  /** Moves this host's running Claude terminals off the account a switch left, except the ones a
   *  window holds (it moves those itself); says what it did. */
  move(
    change: ClaudeHostSelectionChange,
    heldPtyIds: ReadonlySet<string> = new Set()
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    const current = this.host.getAccounts()
    const answered = answeredClaudeMove(this.askedMove, change, current)
    // An answer to an Ask a later switch replaced moves nothing: its snapshots are stale.
    if (change.answersAskFor !== undefined && !answered) {
      return Promise.resolve(undefined)
    }
    this.selectionEpoch += 1
    const move = answered?.change ?? change
    // The switching client's choice wins: this host's own setting is one no paired desktop edits.
    const settings = this.host.getSettings()
    const kept =
      settings?.activeClaudeManagedAccountIdsByRuntime?.hostPick?.keep &&
      manualAccountMovesEnabled('claude')
    const policy: ClaudeSwitchPolicy =
      move.runningSessions ??
      (kept ? 'keep' : settings?.claudeAccountSwitchRunningSessions) ??
      'ask'
    // A selection that moves nothing on the host (the same account again, a WSL lane) leaves the Ask open.
    if (answered || claudeHostAccountSwitch(change).movesHost) {
      this.askedMove = undefined
      this.hostSwitches += 1
      this.latestHostSwitchKeeps = policy === 'keep'
    }
    const hostSwitch = this.hostSwitches
    // The switch is already saved: a failed plan must not fail its reply.
    const planned = this.plans
      .then(() => this.planMove(move, policy, hostSwitch, heldPtyIds, answered?.ptyIds))
      .catch((error: unknown) => {
        console.warn('[runtime] could not plan moving running Claude terminals', error)
        return undefined
      })
    this.plans = planned
    // Why not awaited by the switch: each stop can take seconds, past the client's timeout.
    const previous = this.restartQueue
    this.restartQueue = planned
      .then(async (plan) => {
        await previous
        return plan && this.restartPanes(plan.restart)
      })
      .catch((error: unknown) =>
        console.warn('[runtime] could not move running Claude terminals', error)
      )
    return planned.then((plan) => plan?.summary)
  }

  private allowsLegacyMove(
    change: ClaudeHostSelectionChange,
    hostSwitch: number,
    settings: ReturnType<ClaudeRunningPaneMovesHost['getSettings']>
  ) {
    const selected = settings?.activeClaudeManagedAccountIdsByRuntime
    if (!selected?.hostPick?.keep || !manualAccountMovesEnabled('claude')) {
      return true
    }
    if (change.runningSessions !== 'restart') {
      return change.runningSessions === 'ask'
    }
    if (
      selected.host !== change.after.accountId ||
      hostSwitch !== this.hostSwitches ||
      !this.host.updateSettings
    ) {
      return false
    }
    this.host.updateSettings({
      activeClaudeManagedAccountIdsByRuntime: {
        ...selected,
        hostPick: { id: change.after.accountId, by: 'person' }
      }
    })
    const current = this.host.getSettings()?.activeClaudeManagedAccountIdsByRuntime
    return current?.host === change.after.accountId && !current.hostPick?.keep
  }

  private async planMove(
    change: ClaudeHostSelectionChange,
    policy: ClaudeSwitchPolicy,
    hostSwitch: number,
    heldPtyIds: ReadonlySet<string>,
    onlyPtyIds?: ReadonlySet<string>
  ): Promise<
    | {
        summary: ClaudeHostRunningSessionsMove
        restart: ClaudePaneRestart[]
      }
    | undefined
  > {
    const settings = this.host.getSettings()
    const { fromAccountId, movesHost } = claudeHostAccountSwitch(change)
    if (!movesHost || policy === 'keep' || !this.allowsLegacyMove(change, hostSwitch, settings)) {
      return undefined
    }
    const keepsUnsentText = !onlyPtyIds
    const saved = settings?.claudeManagedAccounts ?? []
    const host = change.after.state
    const panes = this.listPanes()
    const holders = countClaudeSessionHolders(panes)
    const restart: ClaudePaneRestart[] = []
    const canRestartPtyIds = new Set<string>()
    let notMoved = 0
    let canRestart = 0
    for (const pane of panes) {
      if ((onlyPtyIds && !onlyPtyIds.has(pane.pty.ptyId)) || pane.cannotFollow) {
        continue
      }
      const folder = resolveHostClaudePaneFolder(
        this.restartedPanes.get(pane.pty.ptyId),
        pane.session?.transcriptPath,
        saved,
        host,
        process.platform
      )
      const onOutgoing = isClaudePaneOnAccount(folder, fromAccountId, host)
      // The renderer's rule: an unread folder or session may be on the outgoing account.
      const mayBeOnOutgoing = !pane.session || !folder || onOutgoing
      // A window that holds the pane moves it itself.
      if (heldPtyIds.has(pane.pty.ptyId) || folder?.kind === 'own-folder' || !mayBeOnOutgoing) {
        continue
      }
      const running = await this.panes.readForeground(pane.pty.ptyId, 'claude')
      if (running === false) {
        continue
      }
      if (
        running !== true ||
        !pane.session ||
        !folder ||
        this.panes.isAgentTeamsLead(pane.pty.ptyId) ||
        (holders.get(pane.session.id) ?? 0) > 1 ||
        // A restart would refuse it: counted here, so the switch's toast says it stayed behind.
        this.restarts.refusalBeforeStop(pane.pty) !== null ||
        (policy === 'restart' &&
          keepsUnsentText &&
          (await this.restarts.readUnsentText(pane.pty.ptyId)) !== false)
      ) {
        notMoved += 1
        continue
      }
      // Nobody here can answer Ask, and a restart stops a turn mid-work: only an explicit choice does that.
      if (policy !== 'restart') {
        notMoved += 1
        canRestart += 1
        canRestartPtyIds.add(pane.pty.ptyId)
        continue
      }
      restart.push({ ...pane, session: pane.session, keepsUnsentText })
      this.restartingPanes.add(pane.paneKey)
    }
    let askId: string | undefined
    if (canRestart > 0 && hostSwitch === this.hostSwitches) {
      askId = String(hostSwitch)
      this.askedMove = { change, askId, ptyIds: canRestartPtyIds }
    }
    const summary = buildClaudeHostMoveSummary(restart.length, notMoved, canRestart, askId)
    return summary ? { summary, restart } : undefined
  }

  listConnectedPtys(): RuntimePtyWorktreeRecord[] {
    const connected: RuntimePtyWorktreeRecord[] = []
    for (const [ptyId, pty] of this.panes.ptys) {
      if (pty.connected) {
        connected.push(pty)
      } else {
        this.restartedPanes.delete(ptyId)
      }
    }
    return connected
  }

  /** `pty`'s restart note, after paneOf drops one its hook row replaced. */
  restartNoteOf(pty: RuntimePtyWorktreeRecord) {
    return this.paneOf(pty) ? this.restartedPanes.get(pty.ptyId) : undefined
  }

  /** This host's own live terminals with Claude evidence: a status row, a saved record or the launch. */
  listPanes(): ClaudePane[] {
    return this.listConnectedPtys().flatMap((pty) => {
      const pane = this.paneOf(pty)
      return pane && !this.restartingPanes.has(pane.paneKey) ? [pane] : []
    })
  }

  paneOf(pty: RuntimePtyWorktreeRecord): ClaudePane | null {
    const recorded = this.panes.paneKeyOf(pty)
    // SSH relay, other servers' and WSL terminals keep their own logins.
    if (pty.connectionId !== null || isRemoteRuntimePtyId(pty.ptyId) || pty.isWsl || !recorded) {
      return null
    }
    const row = this.panes
      .statusRowsOf(recorded)
      .find((candidate) => conversationAgentOf(candidate.agentType) === 'claude')
    if (row?.structuredHost) {
      return null
    }
    const record = this.panes.savedSessionOf(pty, recorded)
    const launch = pty.launchConfig ?? record?.launchConfig
    if (customAgentKeepsOwnClaudeLogin(launchConfigNamedByStatus(launch, row?.agentType))) {
      return null
    }
    const savedSession = record?.agent === 'claude' ? record.providerSession : undefined
    const rowSession = normalizeAgentProviderSession(row?.providerSession)
    // A launch-seeded row repeats the resumed session's old transcript; only a hook names the new folder.
    if (rowSession && !row?.providerSessionOnly) {
      this.restartedPanes.delete(pty.ptyId)
    }
    const session =
      this.restartedPanes.get(pty.ptyId)?.session ??
      rowSession ??
      normalizeAgentProviderSession(savedSession)
    if (!row && !session && pty.launchAgent !== 'claude' && pty.foregroundAgent !== 'claude') {
      return null
    }
    return {
      pty,
      paneKey: `${pty.worktreeId}\0${recorded}`,
      session: session ?? null,
      ...(row?.executionHost === 'shared' ? { cannotFollow: true } : {})
    }
  }

  private async restartPanes(panes: readonly ClaudePaneRestart[]): Promise<void> {
    for (const pane of panes) {
      const { pty, paneKey } = pane
      let requeued = false
      try {
        requeued = await this.restartOnSelectedAccount(pane)
      } catch (error) {
        console.warn('[runtime] could not move a running Claude terminal', {
          ptyId: pty.ptyId,
          error
        })
      } finally {
        if (!requeued) {
          this.restartingPanes.delete(paneKey)
        }
      }
    }
  }

  /** Whether, right now, the pane still runs `session` in Claude, outside Agent Teams, on an
   *  account other than the selected one: earlier restarts take seconds. A pane this pass just
   *  restarted may still be typing its own resume command, so its foreground isn't required. */
  private async stillMoves(
    ptyId: string,
    session: AgentProviderSessionMetadata,
    justRestarted: boolean
  ): Promise<boolean> {
    if (this.latestHostSwitchKeeps) {
      return false
    }
    const pty = this.panes.ptys.get(ptyId)
    const pane = pty?.connected ? this.paneOf(pty) : null
    if (!pane || pane.session?.id !== session.id || this.panes.isAgentTeamsLead(ptyId)) {
      return false
    }
    const host = this.host.getAccounts()
    const saved = this.host.getSettings()?.claudeManagedAccounts ?? []
    const folder = resolveHostClaudePaneFolder(
      this.restartedPanes.get(pane.pty.ptyId),
      pane.session?.transcriptPath,
      saved,
      host,
      process.platform
    )
    if (isClaudePaneOnAccount(folder, claudeLaunchAccountId(host, host.activeAccountId), host)) {
      return false
    }
    return (
      justRestarted ||
      (await this.panes.readForeground(ptyId, 'claude', this.panes.restartRead)) === true
    )
  }

  /** A switch landing during the restart leaves unknown which account its spawn read: restart again
   *  then, and past the limit hand the pane, still reserved, to a fresh pass. True when handed on. */
  private async restartOnSelectedAccount(pane: ClaudePaneRestart): Promise<boolean> {
    const { session, keepsUnsentText } = pane
    let ptyId = pane.pty.ptyId
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const epoch = this.selectionEpoch
      const restarting = ptyId
      let heldForUnsentText = false
      const result = await this.restarts.restart(
        restarting,
        { agent: 'claude', providerSession: session },
        async () => {
          const moves = await this.stillMoves(restarting, session, attempt > 0)
          // The switch already said this restarts, so only text surely typed since holds it.
          heldForUnsentText =
            moves && keepsUnsentText && (await this.restarts.readUnsentText(restarting)) === true
          return moves && !heldForUnsentText
        },
        () => {
          if (this.latestHostSwitchKeeps) {
            return false
          }
          heldForUnsentText = keepsUnsentText && this.restarts.composerHoldsUnsentText(restarting)
          return !heldForUnsentText
        }
      )
      if (!result.ok) {
        if (heldForUnsentText || result.reason === 'unsent_input') {
          this.host.tellWindowPaneHeld(restarting, pane.pty.worktreeId)
        }
        // After a stop (create_failed) the pane shows a failed start; a view or Start resumes it.
        console.warn('[runtime] a Claude terminal did not move to the selected account', {
          ptyId: restarting,
          reason: result.reason
        })
        return false
      }
      ptyId = result.ptyId
      if (this.selectionEpoch !== epoch) {
        // Its launch-seeded row still names the old folder; only a hook will name the real one.
        this.restartedPanes.set(ptyId, { session, accountId: undefined })
        continue
      }
      const accounts = this.host.getAccounts()
      this.restartedPanes.set(ptyId, {
        session,
        accountId: claudeLaunchAccountId(accounts, accounts.activeAccountId)
      })
      return false
    }
    const replaced = this.panes.ptys.get(ptyId)
    if (!replaced) {
      return false
    }
    this.restartQueue = this.restartQueue.then(() =>
      this.restartPanes([{ ...pane, pty: replaced }])
    )
    return true
  }
}
