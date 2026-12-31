import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { TerminalOrphanAdoption } from '../../terminal/adoption/terminal-orphan-adoption'
import { SshRelayRecovery } from '../../workspaces/ssh-relay-recovery'
import {
  LegacyWorkerTerminalAdoption,
  LegacyWorkerTerminalRollback
} from '../terminal-authority/legacy-worker-terminal-surface'
import { RuntimeLegacyWorkerTerminalRecoveryController } from '../terminal-authority/runtime-legacy-worker-terminal-recovery-controller'
import { RuntimeLegacyWorkerTerminalRecoveryPersistence } from '../terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import { PaneRestartHolds } from './restart-resume/pane-restart-holds'
import { reopenedWorkerTerminals } from './restart-resume/reopened-worker-terminals'
import { TerminalWorkerRestartOffers } from './restart-resume/terminal-worker-restart-offers'
import { TerminalWorkerRestartResume } from './restart-resume/terminal-worker-restart-resume'
import { RestartWorkerStopReporter } from './turn-stops/restart-worker-stop-reporter'
import { reconsiderRestAfterWait } from './turn-stops/worker-presence-report'
import { awaitHomeAnswer } from './restart-resume/restart-home-answer'
import { workerFleetOn } from '../federation/worker-fleet-switch'
import type { WorkerRecovery, WorkerRecoveryDeps } from './worker-recovery-contract'

/** `orca serve` on a worker host: resume orchestration workers a restart cut, without an offer. */
export const RESUME_WORK_ON_RESTART_ENV = 'ORCA_RESUME_WORK_ON_RESTART'

/** The part's own passes, which its controllers start again. */
type RecoveryPasses = Pick<
  WorkerRecovery,
  'lostWorkerReport' | 'reconcileLegacyWorkerTerminals'
> & {
  refreshRestoredOrchestrationAuthority(connectionId?: string | null): Promise<void>
}

/** The controllers behind `WorkerRecoveryPart`: finding workers the last run left, then resuming,
 *  offering or failing each. */
export function createWorkerRecoveryControls(deps: WorkerRecoveryDeps, recovery: RecoveryPasses) {
  const restartResume = createRestartResume(deps)
  const persistence = new RuntimeLegacyWorkerTerminalRecoveryPersistence(
    () => deps.host.store,
    () => deps.orchestration.getExistingOrchestrationDb(),
    (worktreeId) => deps.sessions.findSessionHostId(worktreeId)
  )
  const orphans = new TerminalOrphanAdoption(deps)
  return {
    restartResume,
    persistence,
    orphans,
    sweep: createSweep(deps, recovery, { restartResume, persistence, orphans }),
    paneHolds: new PaneRestartHolds(deps, restartResume),
    offers: new TerminalWorkerRestartOffers({
      getDb: () => deps.orchestration.getExistingOrchestrationDb(),
      resume: restartResume,
      failLost: (dispatchId) => deps.workers.failLostRestartWorker(dispatchId)
    }),
    stopReports: createStopReports(deps, restartResume),
    sshRelays: createSshRelayRecovery(deps, recovery)
  }
}

/** Finds the worker terminals an earlier run left and adopts, holds or settles each. */
function createSweep(
  deps: WorkerRecoveryDeps,
  recovery: RecoveryPasses,
  parts: {
    restartResume: TerminalWorkerRestartResume
    persistence: RuntimeLegacyWorkerTerminalRecoveryPersistence
    orphans: TerminalOrphanAdoption
  }
) {
  const { window, host, orchestration, records, catalog, ptyHost, sessions, workers } = deps
  const { restartResume, persistence } = parts
  const adoption = createAdoption(deps, parts.orphans)
  const rollback = createRollback(deps)
  const sweep: RuntimeLegacyWorkerTerminalRecoveryController =
    new RuntimeLegacyWorkerTerminalRecoveryController({
      getExistingOrchestrationDb: () => orchestration.getExistingOrchestrationDbForReceipts(),
      preparePlan: (dispatchIds) => persistence.prepare(dispatchIds),
      resolveWorkspace: async (candidate) => {
        const scope = await catalog.resolveTerminalWorkspaceLaunchScope(
          `id:${candidate.worktreeId}`
        )
        const resolved = scope.folderWorkspace
          ? catalog.folderWorkspaceToResolvedWorktree(scope.folderWorkspace)
          : await catalog.resolveGitWorktreeSelector(`id:${scope.id}`)
        return { scope, resolved }
      },
      refreshInventory: (worktrees, connectionId) =>
        deps
          .registry()
          .refreshRecordsWithInventory(worktrees, null, undefined, connectionId, false, {
            includeForegroundProcessEvidence: false,
            refreshForegroundAgents: false
          }),
      runMutation: (worktreeId, operation) => ptyHost.terminalLeases.run(worktreeId, operation),
      getActivation: (worktreeId) => adoption.activationOf(worktreeId),
      hasExactPersistedSurface: (candidate) =>
        sessions.hasExactPersistedTerminalSurfaceIdentity(candidate),
      hasExactSurface: (candidate) => sessions.hasExactTerminalSurfaceIdentity(candidate),
      adopt: (candidate, workspace, inventory, activation) =>
        adoption.adopt(candidate, workspace, inventory, activation),
      getRendererEpoch: () => window.rendererGraphEpoch,
      reveal: (candidate) => adoption.reveal(candidate),
      onPtyExit: (candidate) => deps.exits().onPtyExit(candidate.ptyId, 0, candidate.incarnationId),
      persist: (resolutions) => persistence.persist(resolutions),
      rollback: (candidate) => rollback.rollback(candidate),
      reconcileMissing: (candidate) =>
        persistence.reconcileMissing(candidate, recovery.lostWorkerReport),
      holdForRestartResume: ({ dispatchId }) =>
        restartResume.holdForReopen(dispatchId, () => workers.failLostRestartWorker(dispatchId)),
      isResuming: (dispatchId) => restartResume.isHeld(dispatchId),
      notifyResolution: (candidate, resolution) =>
        window.notifier?.resolveLegacyWorkerTerminalRecovery(candidate.paneKey, resolution),
      canRecoverPersistentLocalPtys: () => host.inputs.canRecoverPersistentLocalPtys(),
      listLocalForExitProof: async () =>
        await workers.workerExitProof.listHostInventory(LOCAL_EXECUTION_HOST_ID),
      isLocalExitProven: (processIncarnation) =>
        workers.workerExitProof.isLocalExitProven(processIncarnation),
      isTerminalProvenAbsent: (candidate) => records.leafPtyAbsence.isProvenAbsent(candidate.ptyId),
      hasRequestedReleases: () =>
        (orchestration
          .getExistingOrchestrationDb()
          ?.terminalListing.listWorkerTerminalReleaseBacklog(1).length ?? 0) > 0,
      reconcileRequestedReleases: () => releaseRequestedTerminals(deps, () => sweep.isStopped()),
      reconcile: (options) => recovery.reconcileLegacyWorkerTerminals(options),
      updateRetry: (plan, deferredDispatchIds, options) =>
        sweep.updateRetry(plan, deferredDispatchIds, options)
    })
  return sweep
}

async function releaseRequestedTerminals(
  { host }: WorkerRecoveryDeps,
  isStopped: () => boolean
): Promise<void> {
  const [{ reconcileRequestedWorkerTerminalReleases }, { sweepStoppedWorkerTerminals }] =
    await Promise.all([
      import('../terminal-authority/release/worker-terminal-release-reconciliation'),
      import('../terminal-authority/release/stopped-worker-terminal-release')
    ])
  await reconcileRequestedWorkerTerminalReleases(host.service)
  await sweepStoppedWorkerTerminals(host.service, isStopped)
}

function createAdoption(
  { window, host, records, sessions }: WorkerRecoveryDeps,
  orphans: TerminalOrphanAdoption
) {
  return new LegacyWorkerTerminalAdoption({
    getSavedSession: (worktreeId) => {
      const hostId = sessions.sessionHostIdOf(worktreeId)
      return (
        host.store?.getWorkspaceSession(hostId) ??
        sessions.getWorkspaceSessionForWorktree(worktreeId)
      )
    },
    getTopologyRevision: (worktreeId) => records.getTerminalTopologyRevision(worktreeId),
    adoptOrphans: (request, workspace, inventory) =>
      orphans.adoptUnderLease(request, workspace, inventory),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getDisplayRecord: (pty) => records.terminalTitles.ptyDisplayRecord(pty),
    getNotifier: () => window.notifier
  })
}

function createRollback({ window, host, records, tabs }: WorkerRecoveryDeps) {
  return new LegacyWorkerTerminalRollback({
    terminals: records.terminalIdentity,
    leafKeyOf: (tabId, leafId) => records.getLeafKey(tabId, leafId),
    paneKeyOf: (pty) => records.paneOfPty(pty).paneKey,
    rebuildLeafPtyIndex: () => records.rebuildLeafPtyIndex(),
    getMobileTabs: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    storeMobileTabs: (worktreeId, snapshot) =>
      tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyMobileTabsChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId),
    noteProcessEnded: (paneKey) => host.inputs.reconcileAgentStatusForEndedProcess?.([paneKey]),
    getNotifier: () => window.notifier
  })
}

function createRestartResume({
  window,
  host,
  orchestration,
  mobileTerminals,
  workers
}: WorkerRecoveryDeps) {
  const resume = new TerminalWorkerRestartResume({
    ...reopenedWorkerTerminals(host.service, mobileTerminals),
    // A headless worker host has no one to accept an offer: its operator turns resume on by env.
    resumeWorkOnRestart: () =>
      host.store?.getSettings?.()?.nativeChatResumeWorkOnRestart === true ||
      process.env[RESUME_WORK_ON_RESTART_ENV] === '1',
    // The worker fleet's switch: off, a peer Run's work resumes without waiting for its home.
    homeAnswer: (dispatchId) => {
      if (!workerFleetOn(() => host.store?.getSettings?.())) {
        return null
      }
      const db = orchestration.getExistingOrchestrationDb()
      return db ? awaitHomeAnswer({ getOrchestrationDb: () => db }, dispatchId) : null
    },
    reportResting: (paneKey) => workers.terminalWorkerTurnStops.reportRestingPane(paneKey, true),
    reportContinueWithheld: (dispatchId, handle, hold) =>
      workers.unconfirmedWorkerStarts.reportWithheldContinue(dispatchId, handle, hold),
    decideHeldRest: (dispatchId) =>
      reconsiderRestAfterWait(`dispatch:${dispatchId}`, workers.workerTurnStopReportDeps),
    offersChanged: oncePerSweep(() => window.notifier?.restartOffersChanged())
  })
  // A pane started again in place is bound once its resumed agent reports its conversation there.
  host.inputs.subscribeAgentProviderSessionChanges?.((sessions) =>
    resume.observePaneAgents(sessions)
  )
  return resume
}

/** One notice per sweep, however many workers it offered. */
function oncePerSweep(notify: () => void): () => void {
  let isQueued = false
  return () => {
    if (isQueued) {
      return
    }
    isQueued = true
    queueMicrotask(() => {
      isQueued = false
      notify()
    })
  }
}

function createStopReports(
  { window, orchestration, input, chats, workers, host }: WorkerRecoveryDeps,
  restartResume: TerminalWorkerRestartResume
) {
  return new RestartWorkerStopReporter({
    runtimeId: host.runtimeId,
    runtime: host.service,
    launch: chats.structuredAgentSessionLaunchContinuation,
    messageWaiters: input.messageWaiters,
    reportDeps: workers.workerTurnStopReportDeps,
    getDb: () => orchestration.getExistingOrchestrationDb(),
    getRestartResume: () => restartResume,
    getTurnStops: () => workers.terminalWorkerTurnStops,
    reportUnconfirmedStart: (dispatchId) => workers.reportUnconfirmedWorkerStart(dispatchId),
    observeAgentExit: (paneKey) => workers.observeWorkerAgentExit(paneKey),
    notifyOffersChanged: () => window.notifier?.restartOffersChanged()
  })
}

function createSshRelayRecovery(
  { window, host, sessions, tabs }: WorkerRecoveryDeps,
  recovery: RecoveryPasses
) {
  return new SshRelayRecovery({
    getRepos: () => host.store?.getRepos() ?? [],
    listSessionWorktreeIds: () => [
      ...sessions.getKnownWorkspaceSessionWorktreeIds(),
      ...tabs.mobileSessionTabsByWorktree.keys()
    ],
    hydrateRuntimeOwnedTabs: (worktreeId) =>
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true
      }),
    refreshPtyRecords: () => tabs.refreshMobileSessionPtyRecords(),
    publishTabs: (worktreeId) => tabs.sessionTabsPublication.publishNow(worktreeId),
    refreshRestoredOrchestrationAuthority: (targetId) =>
      recovery.refreshRestoredOrchestrationAuthority(targetId),
    reconcileLegacyWorkerTerminals: (connectionId) =>
      recovery.reconcileLegacyWorkerTerminals({
        connectionId,
        materializeRenderer: window.notifier !== null
      })
  })
}
