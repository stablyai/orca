import type { AgentResumeDeps } from '../../agent-session/lifecycle/agent-resume-contract'
import { AgentResumeRecords } from './agent-resume-records'
import { QuitResumeCapture } from './quit-resume-capture'
import { WorktreeSleepResumeCapturer } from './worktree-sleep-resume-capture'

/** The controllers that keep what a stopped agent resumes from, at its hooks, at a sleep and at quit. */
export function createResumeRecordControls({
  host,
  records,
  sessions,
  agents,
  launches
}: AgentResumeDeps) {
  const readPaneAgentIdentity: typeof agents.readPaneAgentIdentity = (paneKey, saved) =>
    agents.readPaneAgentIdentity(paneKey, saved)
  const getTerminalWorktreeIdForPaneKey = (paneKey: string) =>
    records.getTerminalWorktreeIdForPaneKey(paneKey)
  const getWorkspaceSessionHostIdForWorktree = (worktreeId: string) =>
    sessions.sessionHostIdOf(worktreeId)

  const agentResumeRecords = new AgentResumeRecords({
    getStore: () => host.store,
    getTerminalWorktreeIdForPaneKey,
    getWorkspaceSessionHostIdForWorktree,
    getWorkspaceSessionHostIdsForTab: (worktreeId, tabId) =>
      sessions.sessionHostIdsOfTab(worktreeId, tabId),
    getPtyRecordForPaneKey: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    getLaunchStatementForPaneKey: (paneKey, report) =>
      launches.getLaunchStatementForPaneKey(paneKey, report)
  })

  const quitResumeCapture = new QuitResumeCapture(
    {
      readProviderSessionRows: () => host.inputs.getAgentProviderSessionSnapshot?.() ?? [],
      createTerminalIdentityReadContext: () => records.createTerminalIdentityReadContext(),
      hasLiveTerminalForPaneKey: (paneKey, context) =>
        records.hasLiveTerminalForPaneKey(paneKey, context),
      readPaneAgentIdentity,
      getTerminalWorktreeIdForPaneKey,
      getPtyRecordForPaneKey: (paneKey, context) => records.getPtyRecordForPaneKey(paneKey, context)
    },
    agentResumeRecords
  )

  const sleepResumeRecords = new WorktreeSleepResumeCapturer(
    {
      collectPaneKeysForPty: (ptyId) => records.collectAgentStatusPaneKeysForPty(ptyId),
      getLaunchFacts: (ptyId) => records.ptysById.get(ptyId),
      getAgentPresenceCheck: () => host.inputs.checkHookAgentPresence,
      readProviderSessionRows: (paneKey) =>
        host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? [],
      readPaneAgentIdentity,
      getWorkspaceSessionHostIdForWorktree,
      commitSessionEdit: (hostId, edit) => sessions.commitWorkspaceSessionEdit(hostId, edit)
    },
    agentResumeRecords
  )

  return { agentResumeRecords, quitResumeCapture, sleepResumeRecords }
}
