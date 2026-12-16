import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { waitUntil } from './wait-until'
import {
  answeredClaudeMove,
  buildClaudeHostMoveSummary,
  claudeHostAccountSwitch,
  claudePaneStillNeedsMove,
  countClaudeSessionHolders,
  resolveHostClaudePaneFolder,
  type AskedClaudeMove,
  type ClaudePane,
  type ClaudePaneRestart
} from './claude-host-account-switch'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** The host moves its own running Claude terminals when its account switches: all of them on a host
 *  with no window (serve, orcad), and on a desktop the ones its window doesn't hold. */
export abstract class OrcaRuntimeWithClaudeRunningPaneAccountMove extends OrcaRuntimeWithRestartAgentPaneInPlace {
  private claudePanePlans: Promise<unknown> = Promise.resolve()
  private claudePaneRestarts: Promise<unknown> = Promise.resolve()
  /** Panes queued or mid-restart; their new terminal takes whatever account is selected then. */
  private readonly restartingClaudePanes = new Set<string>()
  /** Panes this host restarted, until their own status row names the conversation again. */
  protected readonly restartedClaudePanes = new Map<
    string,
    /** `undefined`: switches kept landing while it restarted, so its account is unknown. */
    { session: AgentProviderSessionMetadata; accountId: string | null | undefined }
  >()
  /** Bumped by every switch, so a restart can tell its spawn may have read another selection. */
  protected claudeSelectionEpoch = 0
  /** The last switch that left panes running under Ask, for its answer to restart them. */
  private askedClaudeMove: AskedClaudeMove | undefined
  /** Counts the switches that moved the host's account: a plan from before the latest opens no Ask. */
  private claudeHostSwitches = 0

  /** A window moves its own panes and hands over the rest; a host without one moves them all. */
  protected onClaudeAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    if (this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      this.notifier?.accountSelectedElsewhere?.('claude', change)
      return Promise.resolve(undefined)
    }
    return this.moveRunningClaudePanes(change)
  }

  /** Moves this host's running Claude terminals off the account a switch left, except the ones a
   *  window holds (it moves those itself); says what it did. */
  moveRunningClaudePanes(
    change: ClaudeHostSelectionChange,
    heldPtyIds: ReadonlySet<string> = new Set()
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    const current = this.accounts.getClaudeAccountsSnapshot()
    const answered = answeredClaudeMove(this.askedClaudeMove, change, current)
    // An answer to an Ask a later switch replaced moves nothing: its snapshots are stale.
    if (change.answersAskFor !== undefined && !answered) {
      return Promise.resolve(undefined)
    }
    this.claudeSelectionEpoch += 1
    const move = answered?.change ?? change
    // A selection that moves nothing on the host (the same account again, a WSL lane) leaves the Ask open.
    if (answered || claudeHostAccountSwitch(change).movesHost) {
      this.askedClaudeMove = undefined
      this.claudeHostSwitches += 1
    }
    const hostSwitch = this.claudeHostSwitches
    // The switch is already saved: a failed plan must not fail its reply.
    const planned = this.claudePanePlans
      .then(() => this.planClaudePaneMove(move, hostSwitch, heldPtyIds, answered?.ptyIds))
      .catch((error: unknown) => {
        console.warn('[runtime] could not plan moving running Claude terminals', error)
        return undefined
      })
    this.claudePanePlans = planned
    // Why not awaited by the switch: each stop can take seconds, past the client's timeout.
    const previous = this.claudePaneRestarts
    this.claudePaneRestarts = planned
      .then(async (plan) => {
        await previous
        return plan && this.restartClaudePanes(plan.restart)
      })
      .catch((error: unknown) =>
        console.warn('[runtime] could not move running Claude terminals', error)
      )
    return planned.then((plan) => plan?.summary)
  }

  private async planClaudePaneMove(
    change: ClaudeHostSelectionChange,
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
    const settings = this.store?.getSettings()
    const { fromAccountId, movesHost, crossesOrganization } = claudeHostAccountSwitch(change)
    // The switching client's choice wins: this host's own setting is one no paired desktop edits.
    const policy = change.runningSessions ?? settings?.claudeAccountSwitchRunningSessions ?? 'ask'
    // No choice sent means the CLI or a phone, where no one can answer Ask; a window restarts for those too.
    const nobodyAsked = policy === 'ask' && change.runningSessions === undefined
    if (!movesHost || policy === 'keep') {
      return undefined
    }
    const saved = settings?.claudeManagedAccounts ?? []
    const host = change.after.state
    const panes = this.listClaudePanes()
    const holders = countClaudeSessionHolders(panes)
    const restart: ClaudePaneRestart[] = []
    const canRestartPtyIds = new Set<string>()
    let notMoved = 0
    let canRestart = 0
    for (const pane of panes) {
      if (onlyPtyIds && !onlyPtyIds.has(pane.pty.ptyId)) {
        continue
      }
      const folder = resolveHostClaudePaneFolder(
        this.restartedClaudePanes.get(pane.pty.ptyId),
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
      const running = await readAgentPaneForeground(this.ptyController, pane.pty.ptyId, 'claude')
      if (running === false) {
        continue
      }
      const handle = this.handleByPtyId.get(pane.pty.ptyId)
      if (
        running !== true ||
        !pane.session ||
        !folder ||
        crossesOrganization(folder) ||
        (handle !== undefined && this.claudeAgentTeams.holdsHandle(handle)) ||
        (holders.get(pane.session.id) ?? 0) > 1 ||
        // A restart would refuse it: counted here, so the switch's toast says it stayed behind.
        this.restartRefusalBeforeStop(pane.pty) !== null
      ) {
        notMoved += 1
        continue
      }
      // Nobody here can answer Ask, and a restart stops a turn mid-work: only an explicit choice does that.
      if (policy !== 'restart' && !(nobodyAsked && pane.idle)) {
        notMoved += 1
        canRestart += 1
        canRestartPtyIds.add(pane.pty.ptyId)
        continue
      }
      restart.push({ ...pane, session: pane.session, onlyIdle: policy !== 'restart' })
      this.restartingClaudePanes.add(pane.paneKey)
    }
    let askId: string | undefined
    if (canRestart > 0 && hostSwitch === this.claudeHostSwitches) {
      askId = String(hostSwitch)
      this.askedClaudeMove = { change, askId, ptyIds: canRestartPtyIds }
    }
    const summary = buildClaudeHostMoveSummary(restart.length, notMoved, canRestart, askId)
    return summary ? { summary, restart } : undefined
  }

  /** This host's own live terminals with Claude evidence: a status row, a saved record or the launch. */
  protected listClaudePanes(): ClaudePane[] {
    const panes: ClaudePane[] = []
    for (const [ptyId, pty] of this.ptysById) {
      if (!pty.connected) {
        this.restartedClaudePanes.delete(ptyId)
        continue
      }
      const pane = this.claudePaneOf(pty)
      if (pane && !this.restartingClaudePanes.has(pane.paneKey)) {
        panes.push(pane)
      }
    }
    return panes
  }

  protected claudePaneOf(pty: RuntimePtyWorktreeRecord): ClaudePane | null {
    const recorded = this.paneOfPty(pty).paneKey
    // SSH relay, other servers' and WSL terminals keep their own logins.
    if (pty.connectionId !== null || isRemoteRuntimePtyId(pty.ptyId) || pty.isWsl || !recorded) {
      return null
    }
    const row = this.getAgentStatusRowsForPane(recorded).find(
      (candidate) => candidate.agentType === 'claude'
    )
    if (row?.structuredHost) {
      return null
    }
    const record = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[recorded]
    const savedSession = record?.agent === 'claude' ? record.providerSession : undefined
    const rowSession = normalizeAgentProviderSession(row?.providerSession)
    // A launch-seeded row repeats the resumed session's old transcript; only a hook names the new folder.
    if (rowSession && !row?.providerSessionOnly) {
      this.restartedClaudePanes.delete(pty.ptyId)
    }
    const session =
      this.restartedClaudePanes.get(pty.ptyId)?.session ??
      rowSession ??
      normalizeAgentProviderSession(savedSession)
    if (!row && !session && pty.launchAgent !== 'claude' && pty.foregroundAgent !== 'claude') {
      return null
    }
    const idle = row?.state === 'done'
    return { pty, paneKey: `${pty.worktreeId}\0${recorded}`, session: session ?? null, idle }
  }

  private async restartClaudePanes(panes: readonly ClaudePaneRestart[]): Promise<void> {
    for (const { pty, paneKey, session, onlyIdle } of panes) {
      let requeued = false
      try {
        requeued = await this.restartClaudePaneOnSelectedAccount(pty, paneKey, session, onlyIdle)
      } catch (error) {
        console.warn('[runtime] could not move a running Claude terminal', {
          ptyId: pty.ptyId,
          error
        })
      } finally {
        if (!requeued) {
          this.restartingClaudePanes.delete(paneKey)
        }
      }
    }
  }

  /** Whether, right now, the pane still runs `session` in Claude, outside Agent Teams, on an
   *  account other than the selected one: earlier restarts take seconds. A pane this pass just
   *  restarted may still be typing its own resume command, so its foreground isn't required. */
  private async claudePaneStillMoves(
    ptyId: string,
    session: AgentProviderSessionMetadata,
    justRestarted: boolean,
    onlyIdle: boolean
  ): Promise<boolean> {
    const pty = this.ptysById.get(ptyId)
    const pane = pty?.connected ? this.claudePaneOf(pty) : null
    const handle = this.handleByPtyId.get(ptyId)
    if (
      !pane ||
      pane.session?.id !== session.id ||
      (handle !== undefined && this.claudeAgentTeams.holdsHandle(handle))
    ) {
      return false
    }
    const host = this.accounts.getClaudeAccountsSnapshot()
    const saved = this.store?.getSettings().claudeManagedAccounts ?? []
    const restarted = this.restartedClaudePanes.get(ptyId)
    if (!claudePaneStillNeedsMove(restarted, pane.session?.transcriptPath, saved, host)) {
      return false
    }
    // Idle-only moves never stop a turn, including a replacement's: wait for its idle evidence.
    const idle = (): boolean =>
      this.claudePaneOf(this.ptysById.get(ptyId) ?? pane.pty)?.idle === true
    if (onlyIdle && !(await waitUntil(idle, justRestarted ? 15_000 : 0))) {
      return false
    }
    return (
      justRestarted || (await readAgentPaneForeground(this.ptyController, ptyId, 'claude')) === true
    )
  }

  /** A switch landing during the restart leaves unknown which account its spawn read: restart again
   *  then, and past the limit hand the pane, still reserved, to a fresh pass. True when handed on. */
  private async restartClaudePaneOnSelectedAccount(
    pty: RuntimePtyWorktreeRecord,
    paneKey: string,
    session: AgentProviderSessionMetadata,
    onlyIdle: boolean
  ): Promise<boolean> {
    let ptyId = pty.ptyId
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const epoch = this.claudeSelectionEpoch
      const restarting = ptyId
      const result = await this.restartAgentPaneInPlace(
        restarting,
        { agent: 'claude', providerSession: session, useSelectedAccount: true },
        () => this.claudePaneStillMoves(restarting, session, attempt > 0, onlyIdle),
        // Synchronous and last: a turn may have started during the awaited checks above.
        onlyIdle ? (current) => this.claudePaneOf(current)?.idle === true : undefined
      )
      if (!result.ok) {
        // After a stop (create_failed) the pane shows a failed start; a view or Start resumes it.
        console.warn('[runtime] a Claude terminal did not move to the selected account', {
          ptyId: restarting,
          reason: result.reason
        })
        return false
      }
      ptyId = result.ptyId
      if (this.claudeSelectionEpoch !== epoch) {
        // Its launch-seeded row still names the old folder; only a hook will name the real one.
        this.restartedClaudePanes.set(ptyId, { session, accountId: undefined })
        continue
      }
      const accounts = this.accounts.getClaudeAccountsSnapshot()
      this.restartedClaudePanes.set(ptyId, {
        session,
        accountId: claudeLaunchAccountId(accounts, accounts.activeAccountId)
      })
      return false
    }
    const replaced = this.ptysById.get(ptyId)
    if (!replaced) {
      return false
    }
    this.claudePaneRestarts = this.claudePaneRestarts.then(() =>
      this.restartClaudePanes([{ pty: replaced, paneKey, session, idle: false, onlyIdle }])
    )
    return true
  }
}
