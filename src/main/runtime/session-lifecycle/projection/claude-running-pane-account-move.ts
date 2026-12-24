import { CLAUDE_PINNED_CONFIG_DIR_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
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
import {
  answeredClaudeMove,
  buildClaudeHostMoveSummary,
  claudeHostAccountSwitch,
  countClaudeSessionHolders,
  resolveHostClaudePaneFolder,
  type AskedClaudeMove,
  type ClaudePane,
  type ClaudePaneRestart
} from './claude-host-account-switch'
import type { ClaudeHostRunningSessionsMove } from '../../../../shared/agent-accounts/managed-account-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** The host moves its own running Claude terminals when its account switches: all of them on a host
 *  with no window (serve, orcad), and on a desktop the ones its window doesn't hold. */
export abstract class OrcaRuntimeWithClaudeRunningPaneAccountMove extends OrcaRuntimeWithRestartAgentPaneInPlace {
  abstract composerHoldsUnsentText(ptyId: string): boolean
  abstract readUnsentText(ptyId: string): Promise<boolean | null>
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
    const { fromAccountId, movesHost } = claudeHostAccountSwitch(change)
    // The switching client's choice wins: this host's own setting is one no paired desktop edits.
    const policy = change.runningSessions ?? settings?.claudeAccountSwitchRunningSessions ?? 'ask'
    if (!movesHost || policy === 'keep') {
      return undefined
    }
    const panes = this.listClaudePanes().filter(
      ({ pty }) => !pty.launchConfig?.agentEnv[CLAUDE_PINNED_CONFIG_DIR_ENV]
    )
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
        settings?.claudeManagedAccounts ?? [],
        change.after.state,
        process.platform
      )
      const onOutgoing = isClaudePaneOnAccount(folder, fromAccountId, change.after.state)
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
        (handle !== undefined && this.claudeAgentTeams.holdsHandle(handle)) ||
        (holders.get(pane.session.id) ?? 0) > 1 ||
        // A restart would refuse it: counted here, so the switch's toast says it stayed behind.
        this.restartRefusalBeforeStop(pane.pty) !== null ||
        (policy === 'restart' &&
          !onlyPtyIds &&
          (await this.readUnsentText(pane.pty.ptyId)) !== false)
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
      restart.push({ ...pane, session: pane.session, keepsUnsentText: !onlyPtyIds })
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

  protected listConnectedPtys(): RuntimePtyWorktreeRecord[] {
    const connected: RuntimePtyWorktreeRecord[] = []
    for (const [ptyId, pty] of this.ptysById) {
      if (pty.connected) {
        connected.push(pty)
      } else {
        this.restartedClaudePanes.delete(ptyId)
      }
    }
    return connected
  }

  /** This host's own live terminals with Claude evidence: a status row, a saved record or the launch. */
  protected listClaudePanes(): ClaudePane[] {
    return this.listConnectedPtys().flatMap((pty) => {
      const pane = this.claudePaneOf(pty)
      return pane && !this.restartingClaudePanes.has(pane.paneKey) ? [pane] : []
    })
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
    return { pty, paneKey: `${pty.worktreeId}\0${recorded}`, session: session ?? null }
  }

  private async restartClaudePanes(panes: readonly ClaudePaneRestart[]): Promise<void> {
    for (const pane of panes) {
      const { pty, paneKey } = pane
      let requeued = false
      try {
        requeued = await this.restartClaudePaneOnSelectedAccount(pane)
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
    justRestarted: boolean
  ): Promise<boolean> {
    const pty = this.ptysById.get(ptyId)
    const pane = pty?.connected ? this.claudePaneOf(pty) : null
    const handle = this.handleByPtyId.get(ptyId)
    if (
      !pane ||
      pane.pty.launchConfig?.agentEnv[CLAUDE_PINNED_CONFIG_DIR_ENV] ||
      pane.session?.id !== session.id ||
      (handle !== undefined && this.claudeAgentTeams.holdsHandle(handle))
    ) {
      return false
    }
    const host = this.accounts.getClaudeAccountsSnapshot()
    const saved = this.store?.getSettings().claudeManagedAccounts ?? []
    const folder = resolveHostClaudePaneFolder(
      this.restartedClaudePanes.get(pane.pty.ptyId),
      pane.session?.transcriptPath,
      saved,
      host,
      process.platform
    )
    if (isClaudePaneOnAccount(folder, claudeLaunchAccountId(host, host.activeAccountId), host)) {
      return false
    }
    return (
      justRestarted || (await readAgentPaneForeground(this.ptyController, ptyId, 'claude')) === true
    )
  }

  /** A switch landing during the restart leaves unknown which account its spawn read: restart again
   *  then, and past the limit hand the pane, still reserved, to a fresh pass. True when handed on. */
  private async restartClaudePaneOnSelectedAccount(pane: ClaudePaneRestart): Promise<boolean> {
    const { session, keepsUnsentText } = pane
    let ptyId = pane.pty.ptyId
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const epoch = this.claudeSelectionEpoch
      const restarting = ptyId
      let heldForUnsentText = false
      const result = await this.restartAgentPaneInPlace(
        restarting,
        { agent: 'claude', providerSession: session },
        async () => {
          const moves = await this.claudePaneStillMoves(restarting, session, attempt > 0)
          // The switch already said this restarts, so only text surely typed since holds it.
          heldForUnsentText =
            moves && keepsUnsentText && (await this.readUnsentText(restarting)) === true
          return moves && !heldForUnsentText
        },
        () => {
          heldForUnsentText = keepsUnsentText && this.composerHoldsUnsentText(restarting)
          return !heldForUnsentText
        }
      )
      if (!result.ok) {
        if (heldForUnsentText) {
          this.notifier?.agentHeldForUnsentText?.(restarting, {
            agent: 'claude',
            worktreeId: pane.pty.worktreeId
          })
        }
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
      this.restartClaudePanes([{ ...pane, pty: replaced }])
    )
    return true
  }
}
