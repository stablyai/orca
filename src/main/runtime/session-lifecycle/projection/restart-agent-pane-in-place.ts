import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS } from './automatic-pane-move'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../../terminal/launch/terminal-split-wait-timeout'
import { isHostStoppingOrShuttingDown } from '../../../startup/quit/host-shutdown-state'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { OrcaRuntimeWithPaneRestartPreflight } from './pane-restart-preflight'
import { retainManualResume, paneStartRejected, trackSuccessor } from './manual-pane-recovery'
import { retireReplacedPaneBinding } from '../../../ipc/pty/pane/pane-owner-replacement'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AgentSessionResumeClaim } from './agent-session-resume-claims'
import { stillCurrentLater, stillCurrentNow } from './restart-still-current'
import { structuredResumeAllowed } from './restart-structured-ownership'
import { paneRestartCreateGuard, paneRestartWorker, paneTerminalTab } from './restart-pane-parts'
import { personWorkspacePartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type {
  PaneRestartSession,
  AgentPaneRestartRefusal,
  AgentPaneRestartResult
} from './restart-agent-pane-types'

export type { AgentPaneRestartRefusal, AgentPaneRestartResult }

export abstract class OrcaRuntimeWithRestartAgentPaneInPlace extends OrcaRuntimeWithPaneRestartPreflight {
  abstract capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane): PaneRestartWorker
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
    const inspected = this.inspectPaneRestart(ptyId, !!manual)
    if (!inspected.ok) {
      return inspected
    }
    const { pty, paneRef, key, ptyController } = inspected
    const { tabId, leafId } = paneRef
    this.agentPaneRestartsByPaneKey.add(key)
    let finishReplacement: ((id?: string) => void) | undefined
    let replacement: string | undefined
    let stopped = false
    let held: AgentSessionResumeClaim | null = null
    let dispatched = false
    try {
      const starter = this.paneStarter()
      const opening = starter.pending(paneRef)
      const waitMs = session.alreadyAtRest
        ? TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
        : SPLIT_PANE_START_TIMEOUT_MS
      if (opening && (await withTimeout(opening, waitMs, null))?.id !== ptyId) {
        return { ok: false, reason: 'busy' }
      }
      const incarnation = this.ptysById.get(ptyId)?.incarnationId
      // Resolved before the stop, so nothing after it can leave the pane without its agent.
      const { providerSession } = session
      const ownPaneKey = makePaneKey(tabId, leafId)
      const worker = paneRestartWorker(session, pty, ownPaneKey, (pane) =>
        this.capturePaneRestartWorker(pane)
      )
      const resume = await this.resolvePaneRestart(pty, session)
      if (!resume) {
        return { ok: false, reason: 'no_resume_command' }
      }
      // A chat's own resume names its conversation directly, past the terminal input checks.
      if (session.keepLaunchModel && !(await structuredResumeAllowed(resume.command, this))) {
        return { ok: false, reason: 'busy' }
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
          ? this.providerSessionHolders.isLiveInAnotherPane(resumed, ownPaneKey).catch(() => true)
          : Promise.resolve(false)
      if (await liveElsewhere()) {
        return refuse(manual ? 'shared_session' : 'busy')
      }
      const paneTab = () =>
        paneTerminalTab(this.mobileSessionTabsByWorktree.get(pty.worktreeId), tabId, leafId)
      const shownTab = paneTab()
      const wasActive = shownTab?.type === 'terminal' && shownTab.isActive === true
      // Before stillCurrent (the last awaited check) and the stop, whose exit clears the hook rows:
      // a failed replacement still resumes from it.
      const resumeRecord = await this.sleepResumeRecords
        .capture(pty.worktreeId, new Set([ptyId]))
        .catch(() => null)
      if (manual && !retainManualResume(resumeRecord, pty, ownPaneKey, session)) {
        return refuse('resume_conflict')
      }
      const seedCapture = await this.restartHistory(ptyId, !!manual)
      if (seedCapture.busy) {
        return refuse(manual ? 'history_unavailable' : 'busy')
      }
      // Asked together, so neither answer waits out the other's await; a conversation
      // started outside Orca holds no claim and may have appeared since the first check.
      const holderAppeared = this.providerSessionHolders.watch(resumed, ownPaneKey)
      const [wanted, elsewhere] = await Promise.all([
        stillCurrentLater(stillCurrent),
        liveElsewhere()
      ])
      if (!wanted || elsewhere) {
        return refuse(manual ? (wanted ? 'shared_session' : 'foreground_unverified') : 'busy')
      }
      const checkBeforeStop = (): AgentPaneRestartRefusal | null => {
        if (isHostStoppingOrShuttingDown() || this.ptyController !== ptyController) {
          return 'busy'
        }
        const current = this.ptysById.get(ptyId)
        if (
          !current?.connected ||
          this.isPtyStopRequested(ptyId) ||
          current.incarnationId !== incarnation ||
          this.paneOfPty(current).paneKey !== ownPaneKey
        ) {
          return 'not_local'
        }
        // Asked again at the stop, where only a synchronous refusal counts: a cancel may land during the awaits since.
        if (stillCurrentNow(stillCurrent) === false) {
          return manual ? 'foreground_unverified' : 'busy'
        }
        if (manual && session.agent === 'codex' && !ptyController.prepareCodexAccountRestart) {
          return 'restart_unavailable'
        }
        if (manual && !this.isRestoredPaneBoundTo(paneRef, ptyId)) {
          return 'saved_layout_differs'
        }
        // A holder that appeared during the concurrent checks was not in their sample.
        return (
          (holderAppeared() ? (manual ? 'shared_session' : 'busy') : null) ??
          this.restartRefusalBeforeStop(current) ??
          manual?.beforeStop() ??
          (beforeStop(current) ? null : 'busy')
        )
      }
      const failedStart = () => this.failedPaneStart(paneRef, ptyId, manual ? null : resumeRecord)
      const finishSave = manual
        ? await this.paneMoveResumeRecords.save(resumeRecord!, pty, ownPaneKey).catch(() => null)
        : undefined
      if (finishSave === null) {
        return refuse('resume_save_failed')
      }
      const successor =
        manual &&
        trackSuccessor(session, ownPaneKey, pty.worktreeId, (id) => {
          const live = this.ptysById.get(id)
          return live && this.paneOfPty(live).paneKey === ownPaneKey ? live : undefined
        })
      let committed = false
      let releaseRestart: (() => void) | undefined
      try {
        const stopResult = await stopAgentPaneWithOptionalCodexAccountPrep({
          ptyController,
          useCodexAccountPrep: Boolean(session.useSelectedAccount && session.agent === 'codex'),
          intentionalPtyStops: this.intentionalPtyStops,
          pty,
          tabId,
          leafId,
          paneKey: ownPaneKey,
          providerSession,
          command: resume.command,
          launchEnv: resume.env,
          worker,
          manual,
          checkBeforeStop,
          claimReplacement: () => {
            finishReplacement = starter.claimReplacement(paneRef, ptyId)
            return !!finishReplacement
          }
        })
        releaseRestart = stopResult.release
        stopped = stopResult.stopped
        if (!stopResult.ok) {
          claim.settleFailure(false)
          if (stopped) {
            return await failedStart()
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
        const assertCreate = paneRestartCreateGuard(manual, worker)
        assertCreate()
        // A chat stays a chat: the new terminal keeps the pane's view, as changed during the stop if its tab is left.
        const viewTab = paneTab() ?? shownTab
        const viewMode = viewTab?.type === 'terminal' ? viewTab.viewMode : undefined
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
                committed = true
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
            ...(viewMode ? { viewMode } : {}),
            presentation: 'background',
            identity: { tabId, leafId },
            ...(seedCapture.historySeed ? { historySeed: seedCapture.historySeed } : {}),
            reopensPane: true,
            onPtySpawnDispatched: () => {
              if (session.sameAccount?.() === false) {
                throw new Error('pane_restart_account_changed')
              }
              assertCreate()
              dispatched = true
            },
            onPtyCreated: (id, result) => {
              claim.bind(id)
              successor?.note(result)
              worker?.noteCreated(id, result)
            }
          }
        )
        const { status, ptyId: id } = created.tab
        const live = id && this.ptysById.get(id)?.connected && !this.isPtyStopRequested(id)
        if (status === 'ready' && live) {
          if (successor && !successor.matches(id)) {
            return refuse('wrong_successor')
          }
          replacement = id
          await finishSave?.(true)
          return {
            ok: true,
            ptyId: id,
            ...(stopResult.keptOldAccount && { keptOldAccount: true }),
            ...(followup && { followupAccepted: followup.promise })
          }
        }
        claim.settleFailure(dispatched)
        return await failedStart()
      } catch (error) {
        const failed = paneStartRejected(error, !!manual && !committed)
        claim.settleFailure(dispatched && !failed, error)
        console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
        if (manual && !manual.stopBegan) {
          return refuse('preflight_failed')
        }
        return stopped ? await failedStart() : { ok: false, reason: 'stop_failed' }
      } finally {
        try {
          if (manual && !stopped && (!manual.stopBegan || this.ptyStillLive(ptyId, incarnation))) {
            await finishSave?.(false)
          }
          worker?.finish(stopped, replacement, session.sameAccount)
        } finally {
          successor?.ready.resolve(replacement ? (worker?.workerBound ?? true) : false)
          releaseRestart?.()
        }
      }
    } catch (error) {
      held?.settleFailure(dispatched, error)
      console.warn('[runtime] could not restart an agent pane in place', { ptyId, error })
      const reason = manual && !manual.stopBegan ? 'preflight_failed' : 'create_failed'
      return { ok: false, reason }
    } finally {
      this.agentPaneRestartsByPaneKey.delete(key)
      finishReplacement?.(replacement ?? (!stopped && pty.connected ? ptyId : undefined))
    }
  }
}
