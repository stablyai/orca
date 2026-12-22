import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { OrcaRuntimeWithPaneRestartPreflight, retainManualResume } from './pane-restart-preflight'
import { retireReplacedPaneBinding } from '../../../ipc/pty/pane/pane-owner-replacement'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { AgentSessionResumeClaim } from './agent-session-resume-claims'
import { personWorkspacePartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type {
  PaneRestartSession,
  AgentPaneRestartRefusal,
  AgentPaneRestartResult
} from './restart-agent-pane-types'

export type { AgentPaneRestartRefusal, AgentPaneRestartResult }

export abstract class OrcaRuntimeWithRestartAgentPaneInPlace extends OrcaRuntimeWithPaneRestartPreflight {
  abstract capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane): PaneRestartWorker
  protected abstract captureAgentRestartHistorySeed(
    ptyId: string
  ): Promise<{ busy: true } | { busy: false; historySeed?: PtyHistorySeed }>

  /** Restarts a pane's agent conversation in a new terminal in the same tab and leaf; the spawn
   *  applies whatever account is selected now, and `claudeResumeFolder` moves only the Claude
   *  resume itself elsewhere. The replacement must prove the requested conversation for a manual move.
   *  `stillCurrent` confirms, last before the stop, that the pane still runs `session` and should
   *  move. A null `providerSession` starts the agent afresh. */
  async restartAgentPaneInPlace(
    ptyId: string,
    session: PaneRestartSession,
    stillCurrent: () => boolean | Promise<boolean> = () => true,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean = () => true
  ): Promise<AgentPaneRestartResult> {
    const manual = session.manualMove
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
    if (!this.ptyController?.stopAndWait) {
      return { ok: false, reason: manual ? 'restart_unavailable' : 'busy' }
    }
    if (this.agentPaneRestartsByPaneKey.has(paneKey)) {
      return { ok: false, reason: manual ? 'restart_in_progress' : 'busy' }
    }
    this.agentPaneRestartsByPaneKey.add(paneKey)
    let held: AgentSessionResumeClaim | null = null
    let dispatched = false
    try {
      // Resolved before the stop, so nothing after it can leave the pane without its agent.
      const { providerSession } = session
      const ownPaneKey = makePaneKey(tabId, pane.leafId)
      const worker =
        session.alreadyAtRest || session.manualMove
          ? (session.worker ??
            this.capturePaneRestartWorker({
              pty,
              paneKey: ownPaneKey,
              agent: session.agent,
              session: providerSession
            }))
          : undefined
      const resume = await this.resolvePaneRestart(pty, session)
      if (!resume) {
        return { ok: false, reason: 'no_resume_command' }
      }
      const resumed = providerSession ? { agent: session.agent, providerSession } : null
      // Held from before the live-pane check, so no other resume can start this conversation
      // while it runs or in the gap after the stop. A fresh start has no conversation to hold.
      const claim = resumed
        ? this.agentSessionResumeClaims.claim(resumed, ownPaneKey, undefined, !!manual)
        : { bind: () => {}, settleFailure: () => {} }
      if (!claim) {
        return { ok: false, reason: manual ? 'resume_in_progress' : 'busy' }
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
        return refuse(manual ? 'shared_session' : 'busy')
      }
      const wasActive = this.paneWasActive(pty.worktreeId, tabId, pane.leafId)
      // Before stillCurrent (the last awaited check) and the stop, whose exit clears the hook rows:
      // a failed replacement still resumes from it.
      const resumeRecord = await this.sleepResumeRecords
        .capture(pty.worktreeId, new Set([ptyId]))
        .catch(() => null)
      if (session.manualMove && !retainManualResume(resumeRecord, pty, ownPaneKey, session)) {
        return refuse('resume_conflict')
      }
      const seedCapture = await this.captureAgentRestartHistorySeed(ptyId)
      if (seedCapture.busy) {
        return refuse(manual ? 'history_unavailable' : 'busy')
      }
      if (
        !(await Promise.resolve()
          .then(stillCurrent)
          .catch(() => false))
      ) {
        return refuse(manual ? 'foreground_unverified' : 'busy')
      }
      // A conversation started outside Orca holds no claim; it may have appeared during that await.
      if (await liveElsewhere()) {
        return refuse(manual ? 'shared_session' : 'busy')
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
        if (
          manual &&
          session.agent === 'codex' &&
          !this.ptyController?.prepareCodexAccountRestart
        ) {
          return 'restart_unavailable'
        }
        if (manual && !this.isRestoredPaneBoundTo(paneRef, ptyId)) {
          return 'saved_layout_differs'
        }
        return (
          this.restartRefusalBeforeStop(current) ??
          manual?.beforeStop() ??
          (beforeStop(current) ? null : 'busy')
        )
      }
      let stopped = false
      const paneRef = { worktreeId: pty.worktreeId, tabId, leafId: pane.leafId }
      const failedStart = () => this.failedPaneStart(paneRef, ptyId, manual ? null : resumeRecord)
      const clear = manual
        ? await this.saveMoveResume(resumeRecord!, pty, ownPaneKey).catch(() => null)
        : undefined
      if (clear === null) {
        return refuse('resume_save_failed')
      }
      const successor = manual
        ? this.trackSuccessor(session, ownPaneKey, pty.worktreeId)
        : undefined
      let replacement: string | undefined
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
          worker,
          manual,
          checkBeforeStop
        })
        releaseRestart = stopResult.release
        stopped = stopResult.stopped
        if (!stopResult.ok) {
          claim.settleFailure(false)
          if (stopped) {
            return await failedStart()
          }
          if (stopResult.refusal !== 'stop_failed') {
            await clear?.(false)
          }
          const reason = stopResult.refusal
          if (manual && reason === 'busy') {
            return refuse(worker?.eligible() ? 'account_preparation_failed' : 'worker_unavailable')
          }
          return { ok: false, reason }
        }
        // The saved binding still names the stopped terminal, which the create would try to reattach.
        const released = await retireReplacedPaneBinding(this.store, {
          ptyId,
          pane: { ...paneRef, hostId: personWorkspacePartition(pty.worktreeId) ?? undefined }
        })
        if (!released) {
          // Another terminal or a close took the pane meanwhile: nothing is left to resume.
          return refuse('create_failed')
        }
        const assertCreate = () => {
          if (manual?.current() === false) {
            throw new Error('pane_restart_superseded')
          }
          worker?.assertCreate()
        }
        assertCreate()
        const prompt = (manual ? !manual.busy : stopResult.keptOldAccount)
          ? undefined
          : session.followupPrompt
        const followup = prompt ? Promise.withResolvers<boolean>() : undefined
        const created = await this.createRuntimeOwnedMobileSessionTerminal(
          pty.worktreeId,
          wasActive,
          undefined,
          {
            manualStart: successor && {
              assertManualResume: assertCreate,
              onPtySpawnCommitted: () => {
                dispatched = true
              }
            },
            command: resume.command,
            env: resume.env,
            startupCommandDelivery: resume.startupCommandDelivery,
            ...(prompt &&
              followup && {
                startupFollowup: {
                  agent: session.agent,
                  prompt,
                  beforePaste: session.followupBeforePaste,
                  workerBound: successor?.ready.promise ?? worker?.workerBound,
                  ...(successor && { manualContinuation: manual }),
                  assertBeforePromptWrite: () => {
                    successor?.assertCurrent()
                    session.assertBeforeFollowup?.()
                    worker?.assertPrompt()
                  },
                  onSettled: followup.resolve
                }
              }),
            launchConfig: resume.launchConfig,
            launchAgent: resume.launchAgent,
            launchRuntime: resume.launchRuntime,
            ...(resumed ? { resumeProviderSession: resumed.providerSession } : {}),
            spawnIntent: 'user-resume',
            presentation: 'background',
            identity: { tabId, leafId: pane.leafId },
            ...(seedCapture.historySeed ? { historySeed: seedCapture.historySeed } : {}),
            reopensPane: true,
            onPtySpawnDispatched: () => {
              if (session.sameAccount?.() === false) {
                throw new Error('pane_restart_account_changed')
              }
              assertCreate()
              if (!manual) {
                dispatched = true
              }
            },
            onPtyCreated: (id, result) => {
              claim.bind(id)
              successor?.note(result)
              worker?.noteCreated(id, result)
            }
          }
        )
        if (created.tab.status === 'ready' && created.tab.ptyId) {
          if (successor && !successor.matches(created.tab.ptyId)) {
            return refuse('wrong_successor')
          }
          replacement = created.tab.ptyId
          if (clear) {
            await clear(true)
          }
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
          ['tab_not_found', 'terminal_split_source_not_found'].includes(error.message)
        claim.settleFailure(dispatched && !refusedBeforeSpawn, error)
        console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
        return stopped ? await failedStart() : { ok: false, reason: 'stop_failed' }
      } finally {
        try {
          worker?.finish(stopped, replacement, session.sameAccount)
        } finally {
          successor?.ready.resolve(replacement ? (worker?.workerBound ?? true) : false)
          releaseRestart?.()
        }
      }
    } catch (error) {
      held?.settleFailure(dispatched, error)
      console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
      return { ok: false, reason: 'create_failed' }
    } finally {
      this.agentPaneRestartsByPaneKey.delete(paneKey)
    }
  }
}
