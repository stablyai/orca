import { WorktreeRemovalPtyStop } from '../../workspaces/removal/worktree-removal-pty-stop'
import { CoordinatorPaneRetirement } from '../lifecycle/coordinator-pane-retirement'
import { ExactTerminalStop } from './exact-terminal-stop'
import { SharedWorktreeSleeps } from './shared-worktree-sleeps'
import type { TerminalStopsDeps } from './terminal-stops-contract'
import { WorktreeTerminalClose } from './worktree-terminal-close'
import { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import { WorktreeTerminalSleep } from './worktree-terminal-sleep'
import { WorktreeTerminalStops, type ReadyGraphWorkspaces } from './worktree-terminal-stop'

export type TerminalStopControls = ReturnType<typeof createTerminalStopControls>

/** The controllers behind `TerminalStopsPart`: each stops terminals its own way over one inventory. */
export function createTerminalStopControls(
  deps: TerminalStopsDeps,
  markPaneSleeping: (ptyId: string) => void
) {
  const { mainSurfaces, window, host, orchestration, records, catalog, events } = deps
  const { ptyHost, sessions, agents, tabs, tabClose, resume, registry } = deps

  const holdsTerminal = (ptyId: string): boolean => mainSurfaces.holdsTerminal(ptyId)
  /** Main's bound terminals too, registered or not. */
  const boundLeaves = (): Iterable<{ worktreeId: string; ptyId: string | null }> =>
    mainSurfaces.withBoundLeaves([...records.leavesByPtyId.values()].flat())

  const removalPtys = new WorktreeRemovalPtyStop({
    runtime: host.service,
    getLocalProvider: () => host.getLocalProvider(),
    getOnPtyStopped: () => host.inputs.onPtyStopped
  })

  const coordinatorPanes = new CoordinatorPaneRetirement(
    {
      getExistingDb: () => orchestration.getExistingOrchestrationDb(),
      getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      getLeaves: () => records.leaves.values(),
      getProviderSessionRows: () => agents.getAgentProviderSessionRows()
    },
    records.ptyExitFacts
  )

  const terminalInventory = new WorktreeTerminalInventory({
    getPtys: () => records.ptysById,
    getLeaves: () => records.leaves,
    holdsTerminal,
    getPtyLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
    getResolvedWorktreeMap: () => catalog.getResolvedWorktreeMap(),
    refreshPtyRecords: (...args) => registry().refreshPtyWorktreeRecordsFromController(...args)
  })

  const readyGraphWorkspaces: ReadyGraphWorkspaces = {
    captureReadyGraphEpoch: () => window.graphAuthority.captureReadyEpoch(),
    assertStableReadyGraph: (epoch) => window.graphAuthority.assertStableReady(epoch),
    resolveWorkspaceSelector: (selector) => catalog.resolveWorkspaceSelector(selector)
  }

  const exactTerminalStop = new ExactTerminalStop(
    {
      getPtys: () => records.ptysById,
      getPtyController: () => ptyHost.ptyController,
      assertAgentSleepAdmitted: (ptyId) => resume.assertAgentSleepAdmitted(ptyId),
      commitLateSleep: (worktreeId, ptyId) => worktreeTerminalSleep.commitLate(worktreeId, ptyId)
    },
    readyGraphWorkspaces,
    terminalInventory,
    records.intentionalPtyStops
  )

  const worktreeTerminalSleep = new WorktreeTerminalSleep(
    {
      getPtys: () => records.ptysById,
      getPtyController: () => ptyHost.ptyController,
      getTerminalHandlesForPtyId: (ptyId) => records.getTerminalHandlesForPtyId(ptyId),
      noteWorkspaceSleepStops: (ptyIds) => resume.sleptAgents.noteWorkspaceSleepStops(ptyIds),
      isPaneTakenOver: (ptyId) => {
        const pty = records.ptysById.get(ptyId)
        const { paneKey } = records.paneOfPty(pty)
        return Boolean(
          paneKey &&
          records.ptyExitFacts.paneHasSuccessorProcess(
            paneKey,
            ptyId,
            pty?.incarnationId ?? undefined
          )
        )
      },
      markPaneSleeping,
      emitClientEvent: (event) => events.emitClientEvent(event)
    },
    ptyHost.terminalLeases,
    terminalInventory,
    records.intentionalPtyStops,
    resume.sleepResumeRecords
  )

  const sharedWorktreeSleeps = new SharedWorktreeSleeps(
    {
      getRepos: () => host.store?.getRepos() ?? [],
      resolveWorkspaceSelector: (selector) => catalog.resolveWorkspaceSelector(selector),
      savedLocalWorktree: (worktreeId) => catalog.worktreeCatalog.savedLocal(worktreeId)
    },
    worktreeTerminalSleep
  )

  const worktreeTerminalStops = new WorktreeTerminalStops(
    {
      getStore: () => host.store,
      getPtys: () => records.ptysById,
      getPtyController: () => ptyHost.ptyController,
      boundLeaves
    },
    readyGraphWorkspaces
  )

  const worktreeTerminalClose = new WorktreeTerminalClose(
    {
      getStore: () => host.store,
      getPtys: () => records.ptysById,
      boundLeaves,
      holdsTerminal,
      getPtyLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId),
      getWorkspaceSessionHostIdForWorktree: (id) => sessions.sessionHostIdOf(id),
      listSessionTabs: (id) =>
        tabs.listMobileSessionTabs(`id:${id}`, undefined, { includeAgentSenders: false }),
      closeWorktreeTabsOwingPtyStops: (id, tabIds) =>
        tabClose.explicitTabClose.closeWorktreeTabs(id, tabIds)
    },
    readyGraphWorkspaces,
    ptyHost.terminalLeases,
    worktreeTerminalStops
  )

  return {
    removalPtys,
    coordinatorPanes,
    terminalInventory,
    exactTerminalStop,
    sharedWorktreeSleeps,
    worktreeTerminalStops,
    worktreeTerminalClose
  }
}
