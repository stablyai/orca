import type { AgentResume, AgentResumeDeps } from '../agent-session/lifecycle/agent-resume-contract'
import { AgentSessionResumeClaims } from './projection/agent-session-resume-claims'
import { PaneMoveResumeRecords } from './projection/pane-move-resume-record'
import { PaneOwnedResume } from './projection/pane-owned-resume'
import { ProviderSessionHolders, rowsReportResumeHold } from './projection/provider-session-holders'

/** The controllers that keep one conversation in one pane while it resumes or moves. */
export function createSessionResumeControls(
  {
    mainSurfaces,
    host,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    restoredPanes,
    launches
  }: AgentResumeDeps,
  inResumeRecordOrder: AgentResume['inResumeRecordOrder']
) {
  const agentSessionResumeClaims = new AgentSessionResumeClaims({
    reported: (hold) =>
      rowsReportResumeHold(
        agents.getAgentRowsForProviderSession(hold.agent, hold.providerSession),
        hold
      ),
    watchExit: (ptyId, onExit) => ptyHost.subscribeToPtyExit(ptyId, onExit),
    watchReports: (onChange) =>
      host.inputs.subscribeAgentProviderSessionChanges?.(onChange) ?? (() => {})
  })

  const providerSessionHolders = new ProviderSessionHolders({
    getRowsForSession: (agent, session) => agents.getAgentRowsForProviderSession(agent, session),
    capturePaneOf: () => records.captureTerminalPaneReader(),
    getPtys: () => records.ptysById,
    paneHoldsSession: (paneKey, panePtyIds) =>
      mainSurfaces.paneHoldsSession(paneKey, panePtyIds, (ptyId) =>
        ptyHost.isPtyKnownExited(ptyId)
      ),
    getAgentPresenceCheck: () => host.inputs.checkHookAgentPresence
  })

  const paneOwnedResume = new PaneOwnedResume(
    {
      getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      getPaneRows: (paneKey) => host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? [],
      readPaneAgentIdentity: (paneKey, record) => agents.readPaneAgentIdentity(paneKey, record),
      mainHoldsSleptPane: (...pane) => restoredPanes.mainHoldsSleptPane(...pane),
      resolveLaunchScope: (selector) =>
        catalog.resolveTerminalWorkspaceLaunchScope(selector, undefined, { reopensPane: true }),
      resolveResumeCommand: (...resume) => launches.resolveMobileSessionResumeCommand(...resume),
      sessionEditsOf: (worktreeId) => {
        const hostId = sessions.sessionHostIdOf(worktreeId)
        return (edit) => sessions.commitWorkspaceSessionEdit(hostId, edit)
      }
    },
    agentSessionResumeClaims,
    providerSessionHolders
  )

  const paneMoveResumeRecords = new PaneMoveResumeRecords({
    getSessionHostId: (worktreeId) => sessions.sessionHostIdOf(worktreeId),
    inResumeRecordOrder,
    commitSessionEdit: (hostId, edit) => sessions.commitWorkspaceSessionEdit(hostId, edit)
  })

  return {
    agentSessionResumeClaims,
    providerSessionHolders,
    paneOwnedResume,
    paneMoveResumeRecords
  }
}
