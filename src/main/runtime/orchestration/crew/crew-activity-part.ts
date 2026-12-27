import type { AgentActivityOrchestrationResult } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import * as BotHosts from '../../construction/lazy-bot-runtime-hosts'
import { ClaudeAgentTeamLeads } from '../../terminal/launch/claude-agent-team-leads'
import type { OrchestrationChangeAnnouncements } from '../db/orchestration-change-announcements'
import type { OrchestrationDb } from '../db/orchestration-db'
import { askerStillRuns, type AskerReaders } from '../owner-answers/owner-answer-askers'
import {
  notifyAgentQuestionLazy,
  startRestoredWorkerMailLazy
} from '../restored-worker-mail-startup'
import type { CrewActivity, CrewActivityDeps } from './crew-activity-contract'
import { createCrewOrchestrationChanges } from './crew-orchestration-changes'
import { crewReadModelHost } from './crew-read-model-host'
import type { RuntimeCrewReadModelHost } from './runtime-crew-read-model'

export class CrewActivityPart implements CrewActivity {
  readonly claudeTeamLeads: ClaudeAgentTeamLeads

  private readonly orchestrationChanges: OrchestrationChangeAnnouncements

  constructor(private readonly deps: CrewActivityDeps) {
    this.orchestrationChanges = createCrewOrchestrationChanges(deps)
    this.claudeTeamLeads = createClaudeTeamLeads(deps)
  }

  // The database a crew is read from

  setOrchestrationDb(db: OrchestrationDb): void {
    const { orchestration, mail, workers } = this.deps
    workers.disposeChatWorkerModelWaits()
    workers.releaseUsageLimitStalls()
    orchestration.orchestrationDatabase.replace(db, () => {
      orchestration.orchestrationFederation.resetForDatabaseChange()
      mail.mailPointerRepointScheduler.clear()
      mail.restoredMailRedrive.stop()
      mail.coordinatorBindRedrive.reset()
    })
    this.bindOrchestrationReaders(db)
  }

  askerReaders(): AskerReaders {
    const { orchestration, records } = this.deps
    return {
      confirmAgent: (...args) => orchestration.orchestrationCallerVerifier.confirmAgent(...args),
      handleForPane: (paneKey) => records.getTerminalHandleForPaneKey(paneKey)
    }
  }

  bindOrchestrationReaders(db: OrchestrationDb): void {
    const { orchestration, mail } = this.deps
    mail.mailHandBack.bind(db)
    db.ownerQuestionsReopenedListener = () => mail.notifyOwnerMessagesChanged()
    db.askerStillRuns = (asker) => askerStillRuns(this.askerReaders(), asker)
    orchestration.crewDatabaseWatch.bind(db)
    orchestration.ensureOrchestrationFederationRelay()
    mail.scheduleRestoredMessageRepoints()
    this.orchestrationChanges.bind(db)
  }

  /** Starts what the last run left waiting in this database: mail, bot groups and open questions. */
  continueRestoredWorkerMail(db: OrchestrationDb): void {
    const { host, orchestration, bots } = this.deps
    const isCurrent = () => orchestration.openedDb === db
    startRestoredWorkerMailLazy(host.service, db, isCurrent)
    BotHosts.restoreBotGroups(host.service, () => isCurrent() && !db.isClosed)
    bots.startQuestionReconciler(db, (...question) =>
      notifyAgentQuestionLazy(host.service, ...question)
    )
  }

  // What a crew shows

  getCrewReadModelHost(): RuntimeCrewReadModelHost {
    return crewReadModelHost(this.deps)
  }

  readAgentOrchestrationSince(sinceRevision?: number): AgentActivityOrchestrationResult {
    return this.orchestrationChanges.lineageSince(sinceRevision)
  }

  /** The task each pane was dispatched, by pane key, as `worktree.ps` rows title it. */
  readonly listAgentTasksByPaneKey = () => this.deps.bots.agentOrchestrationByPaneKey() ?? {}
}

function createClaudeTeamLeads({
  host,
  orchestration,
  records,
  ptyHost,
  input,
  queries,
  tabClose,
  launches
}: CrewActivityDeps): ClaudeAgentTeamLeads {
  return new ClaudeAgentTeamLeads(
    {
      terminals: {
        splitTerminal: (handle, options) => launches.splitTerminal(handle, options),
        allocateTerminalHandle: () => records.createPreAllocatedTerminalHandle(),
        readTerminal: (handle, options) => queries.readTerminal(handle, options),
        sendTerminal: (handle, action, options) => input.sendTerminal(handle, action, options),
        focusTerminal: (handle) => queries.terminalFocus.focus(handle),
        closeTerminal: (handle) => tabClose.closeTerminal(handle),
        showTerminal: (handle) => queries.showTerminal(handle)
      },
      getHandleForPaneKey: (paneKey) => records.getTerminalHandleForPaneKey(paneKey),
      getHandleRecord: (handle) => records.handles.get(handle),
      getLivePty: (handle) => records.getLivePtyForHandle(handle),
      getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle),
      getPty: (ptyId) => records.ptysById.get(ptyId),
      getLivenessVerdict: (ptyId) => ptyHost.getPtyLivenessVerdict(ptyId)
    },
    orchestration.claudeAgentTeams,
    host.inputs.prepareClaudeAuth ?? undefined
  )
}
