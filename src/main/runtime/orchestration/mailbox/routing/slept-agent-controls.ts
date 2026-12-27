import type { AgentResumeDeps } from '../../../agent-session/lifecycle/agent-resume-contract'
import { queueTerminalWorkspaceCommand } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { MailWakeLaunches } from './mail-wake-launches'
import { SleepingMail } from './sleeping-mail'
import { SleptAgentPanes } from './slept-agent-panes'
import { SleptAgentWakes } from './slept-agent-wakes'
import { SleptPaneRecords } from './slept-pane-records'
import { SleptPaneResumer } from './slept-pane-resume'
import { isNewWorkPaused } from '#shared/settings/new-work-pause'

export type SleptAgentControls = ReturnType<typeof createSleptAgentControls>

/** The controllers for agents asleep in their panes: who they are, the mail they are owed, and what wakes them. */
export function createSleptAgentControls(deps: AgentResumeDeps) {
  const { window, host, orchestration, records, events } = deps
  const { output, agents, input, restoredPanes } = deps

  const isGraphReady = () => window.graphStatus === 'ready'
  const ptyOfPane = (paneKey: string) => records.getPtyRecordForPaneKey(paneKey)
  const sleepRecordOf = (paneKey: string) => sleepingMail.record(paneKey)

  const paneResumer = new SleptPaneResumer({
    mainHoldsPane: (worktreeId, paneKey) => restoredPanes.mainHoldsSleptPane(worktreeId, paneKey),
    isGraphReady,
    getNotifier: () => window.notifier,
    startPane: (pane, trigger) => restoredPanes.ensureRestoredPaneStarted(pane, trigger)
  })

  const paneRecords = new SleptPaneRecords(() => host.store)

  const mailWakeLaunches: MailWakeLaunches = new MailWakeLaunches({
    getDb: () => orchestration.openedDb,
    getPty: ptyOfPane,
    isGraphReady,
    processes: {
      readLaunchedAgentForeground: (...args) => agents.readLaunchedAgentForeground(...args),
      subscribeToTerminalData: (...args) => output.subscribeToTerminalData(...args),
      readRecentTerminalOutput: (...args) => output.readRecentTerminalOutput(...args),
      launchedAgentHostProvesAgent: (ptyId) => agents.launchedAgentHostProvesAgent(ptyId),
      readStartedAt: (...process) => records.terminalRunFacts.readProcessStartedAt(...process)
    },
    readAgentRows: (paneKey) => host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? [],
    confirmed: (record) => sleepingMail.wake.confirmed(record),
    settled: (paneKey) => sleepingMail.publish({ panes: [paneKey] })
  })

  const sleepingMail: SleepingMail = new SleepingMail(
    {
      getDb: () => orchestration.openedDb,
      newWorkPaused: () => isNewWorkPaused(host.store?.getSettings?.()),
      openDb: () => void orchestration.getExistingOrchestrationDb(),
      getWaiters: (mailbox) => input.messageWaiters.get(mailbox),
      paneOfHandle: (handle) => sleptAgents.paneForHandle(handle)?.paneKey ?? null,
      getAgentWakes: () => sleptAgentWakes,
      queueWake: (worktreeId, run) =>
        queueTerminalWorkspaceCommand(host.service, `id:${worktreeId}`, { kind: 'wake', run }),
      sendHeldWorktrees: (change) => window.notifier?.sleepingMailChanged?.(change),
      changes: {
        getCrew: () => orchestration.crewChanges,
        onClientEvent: (listener) =>
          events.clientEvents.on(listener, { consumesTerminalSideEffects: false }),
        onAgentRowChanged: (listener) => host.subscribeAgentStatusRowChanges(listener)
      }
    },
    paneRecords,
    mailWakeLaunches,
    paneResumer
  )

  const sleptAgents: SleptAgentPanes = new SleptAgentPanes({
    identity: records.terminalIdentity,
    leafHandles: records.sleptLeafHandles,
    recordIndex: paneRecords.index,
    watchRecords: () => sleepingMail.watch(),
    sleepRecordOf,
    getGraphStatus: () => window.graphStatus,
    ptyOfPane,
    storedPaneBinding: (pane) => restoredPanes.storedPaneBinding(pane),
    continueLineCursors: (handle, ptyId) =>
      records.terminalLineCursors.continueHandle(handle, ptyId)
  })

  const sleptAgentWakes: SleptAgentWakes = new SleptAgentWakes({
    identity: records.terminalIdentity,
    agents: sleptAgents,
    resumer: paneResumer,
    sleepRecordOf,
    ptyOfPane,
    queueWorkspaceCommand: (workspace, command) =>
      queueTerminalWorkspaceCommand(host.service, workspace, command),
    waitForTerminal: (handle, options) => input.waitForTerminal(handle, options),
    terminalWait: input.terminalWait
  })

  return { paneRecords, mailWakeLaunches, sleepingMail, sleptAgents, sleptAgentWakes }
}
