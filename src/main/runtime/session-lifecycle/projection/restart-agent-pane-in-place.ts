import { OrcaRuntimeWithResumeAgentSessionInWorkspace } from './resume-agent-session-in-workspace'
import { retireReplacedPaneBinding } from '../../../ipc/pty/pane/pane-owner-replacement'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { replacedPaneBindingState } from '../../../persistence/loading-store/terminal-bindings/replaced-pane-binding'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeSleepResumeRecorder } from '../../terminal/stop/worktree-sleep-resume-records'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { withLaunchModelArgs } from '../../../../shared/agent-session/lifecycle/resume/sleeping-agent-launch-config'
import type { AgentSessionResumeClaim } from './agent-session-resume-claims'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { personWorkspacePartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'

export type AgentPaneRestartRefusal =
  /** Not a live terminal of this host's own (an SSH relay or another server's pane). */
  | 'not_local'
  /** A client viewing the pane would be left on a dead pane by an older Orca. */
  | 'viewer_cannot_follow'
  | 'no_resume_command'
  | 'busy'
  /** The saved layout gives the pane to another terminal or lacks its tab: the binding retire after
   *  the stop would refuse, leaving no replacement. */
  | 'saved_layout_differs'
  /** The stop was sent but its exit unconfirmed: the terminal may still end, with no replacement. */
  | 'stop_failed'
  /** Stopped, but no new terminal took the pane: it is left as a slept pane, so its next view
   *  starts it afresh and resumes the conversation. */
  | 'create_failed'

export type AgentPaneRestartResult =
  | { ok: true; ptyId: string; keptOldAccount?: true; followupAccepted?: Promise<boolean> }
  | { ok: false; reason: AgentPaneRestartRefusal }

export abstract class OrcaRuntimeWithRestartAgentPaneInPlace extends OrcaRuntimeWithResumeAgentSessionInWorkspace {
  private readonly agentPaneRestartsByPaneKey = new Set<string>()
  protected abstract readonly sleepResumeRecords: WorktreeSleepResumeRecorder

  /** Restarts a pane's agent conversation in a new terminal in the same tab and leaf; the spawn
   *  applies whatever account is selected now, and `claudeResumeFolder` moves only the Claude
   *  resume itself elsewhere. Refusals other than `stop_failed` and `create_failed` stop nothing.
   *  `stillCurrent` confirms, last before the stop, that the pane still runs `session` and should
   *  move. A null `providerSession` starts the agent afresh. */
  async restartAgentPaneInPlace(
    ptyId: string,
    session: {
      agent: TuiAgent
      providerSession: AgentProviderSessionMetadata | null
      /** The launch recipe to resume with when the pane's own was retired by the agent's exit. */
      launchConfig?: SleepingAgentLaunchConfig
      /** A chat's own restart resumes with the model it was launched with; account moves keep the recipe as is. */
      keepLaunchModel?: boolean
      followupPrompt?: string
      alreadyAtRest?: boolean
      useSelectedAccount?: true
      claudeResumeFolder?: ClaudeResumeFolder
    },
    stillCurrent: () => boolean | Promise<boolean> = () => true,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean = () => true
  ): Promise<AgentPaneRestartResult> {
    const pty = this.ptysById.get(ptyId)
    const recorded = this.paneOfPty(pty)
    const pane = parsePaneKey(recorded.paneKey ?? '')
    const tabId = recorded.tabId
    if (
      !pty?.connected ||
      pty.connectionId !== null ||
      isRemoteRuntimePtyId(ptyId) ||
      !pane ||
      !tabId
    ) {
      return { ok: false, reason: 'not_local' }
    }
    if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(ptyId)) {
      return { ok: false, reason: 'viewer_cannot_follow' }
    }
    const paneKey = `${pty.worktreeId}\0${tabId}\0${pane.leafId}`
    if (this.agentPaneRestartsByPaneKey.has(paneKey) || !this.ptyController?.stopAndWait) {
      return { ok: false, reason: 'busy' }
    }
    this.agentPaneRestartsByPaneKey.add(paneKey)
    let held: AgentSessionResumeClaim | null = null
    let dispatched = false
    try {
      // Resolved before the stop, so nothing after it can leave the pane without its agent.
      const { providerSession } = session
      const config = session.launchConfig ?? pty.launchConfig ?? undefined
      const resume = await this.resolveTerminalWorkspaceLaunchScope(
        `id:${physicalWorkspaceOf(pty.worktreeId)}`
      )
        .then((workspace) =>
          providerSession
            ? this.resolveMobileSessionResumeCommand(workspace, {
                ...session,
                providerSession,
                launchConfig: session.keepLaunchModel ? withLaunchModelArgs(config) : config
              })
            : this.resolveMobileSessionTerminalCommand(workspace, { agent: session.agent })
        )
        .catch(() => null)
      if (!resume) {
        return { ok: false, reason: 'no_resume_command' }
      }
      const ownPaneKey = makePaneKey(tabId, pane.leafId)
      const resumed = providerSession ? { agent: session.agent, providerSession } : null
      // Held from before the live-pane check, so no other resume can start this conversation
      // while it runs or in the gap after the stop. A fresh start has no conversation to hold.
      const claim = resumed
        ? this.agentSessionResumeClaims.claim(resumed, ownPaneKey)
        : { bind: () => {}, settleFailure: () => {} }
      if (!claim) {
        return { ok: false, reason: 'busy' }
      }
      held = claim
      const refuse = (reason: AgentPaneRestartRefusal): AgentPaneRestartResult => {
        claim.settleFailure(false)
        return { ok: false, reason }
      }
      const liveElsewhere = (): Promise<boolean> =>
        resumed
          ? this.isProviderSessionLiveInAnotherPane(resumed, ownPaneKey).catch(() => true)
          : Promise.resolve(false)
      if (await liveElsewhere()) {
        return refuse('busy')
      }
      const shownTab = this.mobileSessionTabsByWorktree
        .get(pty.worktreeId)
        ?.tabs.find(
          (tab) =>
            tab.type === 'terminal' && tab.parentTabId === tabId && tab.leafId === pane.leafId
        )
      const wasActive = shownTab?.isActive === true
      // A chat stays a chat: the new terminal keeps the pane's view.
      const viewMode = shownTab?.type === 'terminal' ? shownTab.viewMode : undefined
      // Before stillCurrent (the last awaited check) and the stop, whose exit clears the hook rows:
      // a failed replacement still resumes from it.
      const resumeRecord = await this.sleepResumeRecords
        .capture(pty.worktreeId, new Set([ptyId]))
        .catch(() => null)
      if (
        !(await Promise.resolve()
          .then(stillCurrent)
          .catch(() => false))
      ) {
        return refuse('busy')
      }
      // A conversation started outside Orca holds no claim; it may have appeared during that await.
      if (await liveElsewhere()) {
        return refuse('busy')
      }
      const checkBeforeStop = (): AgentPaneRestartRefusal | null => {
        const current = this.ptysById.get(ptyId)
        if (
          !current?.connected ||
          (current.incarnationId ?? null) !== (pty.incarnationId ?? null) ||
          this.paneOfPty(current).paneKey !== recorded.paneKey
        ) {
          return 'not_local'
        }
        return this.restartRefusalBeforeStop(current) ?? (beforeStop(current) ? null : 'busy')
      }
      let stopped = false
      // Left as a slept pane is: its next view starts it afresh and resumes the conversation.
      const failedStart = async (): Promise<AgentPaneRestartResult> => {
        // A closed tab or a successor terminal owns the pane now: its saved state stays theirs.
        const bound = this.storedPaneBinding({
          worktreeId: pty.worktreeId,
          tabId,
          leafId: pane.leafId
        })
        if (bound === null || (bound !== undefined && bound !== ptyId)) {
          return { ok: false, reason: 'create_failed' }
        }
        if (resumeRecord) {
          await this.sleepResumeRecords.persist(pty.worktreeId, resumeRecord, [ptyId])
        }
        this.forgetStoppedPaneTerminal(pty.worktreeId, tabId, pane.leafId, ptyId)
        return { ok: false, reason: 'create_failed' }
      }
      let releaseRestart: (() => void) | undefined
      try {
        const stopResult = await stopAgentPaneWithOptionalCodexAccountPrep({
          ptyController: this.ptyController,
          useCodexAccountPrep: Boolean(session.useSelectedAccount && session.agent === 'codex'),
          intentionalPtyStops: this.intentionalPtyStops,
          pty,
          tabId,
          leafId: pane.leafId,
          paneKey: ownPaneKey,
          providerSession,
          command: resume.command,
          launchEnv: resume.env,
          checkBeforeStop
        })
        releaseRestart = stopResult.release
        stopped = stopResult.stopped
        if (!stopResult.ok) {
          claim.settleFailure(false)
          return stopped ? await failedStart() : { ok: false, reason: stopResult.refusal }
        }
        if (session.alreadyAtRest) {
          this.terminalWorkerRestartResume.skipContinueForHeldPane(ownPaneKey)
        }
        // The saved binding still names the stopped terminal, which the create would try to reattach.
        const released = await retireReplacedPaneBinding(this.store, {
          ptyId,
          pane: {
            worktreeId: pty.worktreeId,
            tabId,
            leafId: pane.leafId,
            // A teammate's pane is saved in their lists' partition.
            hostId: personWorkspacePartition(pty.worktreeId) ?? undefined
          }
        })
        if (!released) {
          // Another terminal or a close took the pane meanwhile: nothing is left to resume.
          return refuse('create_failed')
        }
        const prompt = stopResult.keptOldAccount ? undefined : session.followupPrompt
        const followup = prompt ? Promise.withResolvers<boolean>() : undefined
        const created = await this.createRuntimeOwnedMobileSessionTerminal(
          pty.worktreeId,
          wasActive,
          undefined,
          {
            command: resume.command,
            env: resume.env,
            startupCommandDelivery: resume.startupCommandDelivery,
            ...(prompt &&
              followup && {
                startupFollowup: { agent: session.agent, prompt, onSettled: followup.resolve }
              }),
            launchConfig: resume.launchConfig,
            launchAgent: resume.launchAgent,
            launchRuntime: resume.launchRuntime,
            ...(resumed ? { resumeProviderSession: resumed.providerSession } : {}),
            spawnIntent: 'user-resume',
            ...(viewMode ? { viewMode } : {}),
            presentation: 'background',
            identity: { tabId, leafId: pane.leafId },
            reopensPane: true,
            onPtySpawnDispatched: () => {
              dispatched = true
            },
            onPtyCreated: claim.bind
          }
        )
        if (created.tab.status === 'ready' && created.tab.ptyId) {
          return {
            ok: true,
            ptyId: created.tab.ptyId,
            ...(stopResult.keptOldAccount && { keptOldAccount: true }),
            ...(followup && { followupAccepted: followup.promise })
          }
        }
        claim.settleFailure(dispatched)
        return await failedStart()
      } catch (error) {
        const refusedBeforeSpawn =
          error instanceof Error &&
          (error.message === 'tab_not_found' || error.message === 'terminal_split_source_not_found')
        claim.settleFailure(dispatched && !refusedBeforeSpawn, error)
        console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
        return stopped ? await failedStart() : { ok: false, reason: 'stop_failed' }
      } finally {
        releaseRestart?.()
      }
    } catch (error) {
      held?.settleFailure(dispatched, error)
      console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
      return { ok: false, reason: 'create_failed' }
    } finally {
      this.agentPaneRestartsByPaneKey.delete(paneKey)
    }
  }

  protected restartRefusalBeforeStop(
    pty: RuntimePtyWorktreeRecord
  ): 'viewer_cannot_follow' | 'saved_layout_differs' | null {
    if (!this.terminalViewSubscribers.everyRemoteViewFollowsHostRespawn(pty.ptyId)) {
      return 'viewer_cannot_follow'
    }
    const recorded = this.paneOfPty(pty)
    const leafId = parsePaneKey(recorded.paneKey ?? '')?.leafId
    const saved = this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
    const taken =
      saved !== undefined &&
      recorded.tabId !== null &&
      leafId !== undefined &&
      replacedPaneBindingState(saved, {
        worktreeId: pty.worktreeId,
        tabId: recorded.tabId,
        leafId,
        ptyId: pty.ptyId
      }) === 'taken'
    return taken ? 'saved_layout_differs' : null
  }

  /** The terminal service refuses to reattach a terminal it was told to kill, so the pane's row
   *  stops naming it, as the saved layout already does. */
  private forgetStoppedPaneTerminal(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string
  ): void {
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    let changed = false
    const tabs = snapshot?.tabs.map((tab) => {
      if (tab.type !== 'terminal' || tab.parentTabId !== tabId) {
        return tab
      }
      const own = tab.leafId === leafId && tab.ptyId === ptyId
      const layout = tab.parentLayout
      const inLayout = layout?.ptyIdsByLeafId?.[leafId] === ptyId
      if (!own && !inLayout) {
        return tab
      }
      changed = true
      const { [leafId]: _stopped, ...ptyIdsByLeafId } = layout?.ptyIdsByLeafId ?? {}
      return {
        ...tab,
        ...(own ? { ptyId: null, incarnationId: null } : {}),
        ...(layout && inLayout ? { parentLayout: { ...layout, ptyIdsByLeafId } } : {})
      }
    })
    if (snapshot && tabs && changed) {
      this.storeMobileSessionSnapshot(worktreeId, { ...snapshot, tabs })
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
  }
}
