import {
  followAgentPhasesForBots,
  followWorktreeLifecycleForBots
} from '../../../bots/core/bot-change-notices'
import { isOwnerWorkPane } from '../../../bots/team-share/work-person'
import { forgetPairedReads } from '../../../bots/work/bot-paired-handed-agents'
import { publishTerminalAgentAttention } from '../../client/events/terminal-agent-attention-events'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import { isStatuslessClaude } from '../../terminal/wait/claude-mail-composer'
import { watchMovedWorkerResumeSessions } from '../../rpc/methods/orchestration/worker/follow-up/worker-resume-session-capture'

/** Who hears that an agent started, stopped or changed its session. Subscription order is call order. */
export function followAgentChanges(parts: RuntimeParts): void {
  const { host, orchestration, agents, events, phoneAlerts, workers } = parts
  const { agentTransitions } = agents
  const { inputs, service } = host

  // Subscribe before phone push and worker turn-stops so in-flight switches register synchronously.
  agentTransitions.subscribe((change, row) =>
    parts.usageLimits.terminalUsageLimit.observe(change, row)
  )
  agentTransitions.subscribeHostLists((change) =>
    phoneAlerts.terminalAgentPhonePush.observe(change)
  )
  followAgentsForBots(parts)
  // A paired computer that comes back is asked again at once, not after its unreachable backoff.
  inputs.orchestrationEnvironmentTransport?.onEnvironmentVerified?.((environmentId) =>
    forgetPairedReads(service, environmentId)
  )
  followWorkspacesForBots(parts)
  agentTransitions.subscribe((change) => workers.terminalWorkerApprovals.observePaneChange(change))
  agentTransitions.subscribe((change) => workers.terminalWorkerTurnStops.observe(change))
  agentTransitions.subscribe((change) => workers.workerAutoReleaseActivity.observePane(change))
  offerMailAtStatuslessTurnEnd(parts)

  const saveMovedWorkerSessions = watchMovedWorkerResumeSessions(
    workers,
    () => orchestration.openedDb
  )
  const saveWorkerSessions: typeof saveMovedWorkerSessions = (panes) => {
    try {
      saveMovedWorkerSessions(panes)
    } catch (error) {
      console.warn('[orchestration] a worker conversation change was not saved', error)
    }
  }
  inputs.subscribeAgentProviderSessionChanges?.(saveWorkerSessions)
  // A terminal assigned mid-turn may finish the brief without starting another turn.
  agentTransitions.subscribe((change) => {
    if (change.kind === 'moved' && (change.to === 'working' || change.from === 'working')) {
      saveWorkerSessions([change])
    }
  })

  // The sidebar's stamps, before any status store attaches, so its rows reach them as seeds.
  parts.sidebar.sidebarFacts?.sortStamps.attachAgentTransitions(agentTransitions)

  // Both host-list ownership gates must be set before any status store attaches, and a window whose
  // session mirrors are parked hears an agent finish or need input through this event.
  agentTransitions.isOwnerWorkPane = (paneKey, worktreeId) =>
    isOwnerWorkPane(service, paneKey, worktreeId)
  phoneAlerts.terminalAgentPhonePush.isHostListPane = agentTransitions.isHostListPane
  publishTerminalAgentAttention(agentTransitions, (event) => events.emitClientEvent(event))
}

/** A statusless Claude's or Kimi's turn end reaches no title or OSC 7501 edge, so its hook offers the mail. */
function offerMailAtStatuslessTurnEnd({ agents, records, mail }: RuntimeParts): void {
  agents.agentTransitions.subscribe((change, row) => {
    if (change.kind !== 'observed' || change.phase === 'working') {
      return
    }
    const pty = records.getPtyRecordForPaneKey(change.paneKey)
    if (!pty) {
      return
    }
    if (row?.agentType === 'claude') {
      const handle = isStatuslessClaude(pty) && records.handleByPtyId.get(pty.ptyId)
      if (handle) {
        // As new mail does: the shell before this Claude may have used up the tries to find an agent in front.
        mail.deliverPendingMessagesForHandle(handle)
      }
    } else if (agents.tuiIdleEvidenceSource.getHookTurn?.(pty.ptyId, 'kimi')?.state === 'done') {
      mail.deliverPendingMessagesForPty(pty.ptyId)
    }
  })
}

function followAgentsForBots({ agents, bots }: RuntimeParts): void {
  followAgentPhasesForBots(agents.agentTransitions, bots.botChangeNotices, {
    hasBots: () => bots.records.list().length > 0,
    botOfWorkspace: (worktreeId) => bots.botOfWorkspace(worktreeId),
    botOfPane: (paneKey) => {
      const index = bots.botChatTreeIndex
      const byPane = index?.botOfPane(paneKey)
      if (byPane) {
        return byPane
      }
      // A worker pane's Dispatch names its bot once the index has placed it.
      const dispatchId = agents.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId
      return dispatchId ? (index?.botOfDispatch(dispatchId) ?? null) : null
    },
    groupRoomOf: (sessionId) => bots.botSessions.groupRoomOf(sessionId)?.group.id ?? null,
    workerPhase: bots.botItems.join.phases.notifier(
      () => bots.botItems.openedStore(),
      (botIds) => bots.botChangeNotices.changed({ botIds, kinds: ['workers'] })
    ),
    terminalDispatch: (paneKey) =>
      agents.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId,
    readEveryBot: () => bots.botChatTreeIndex?.readEveryBot() !== false
  })
}

function followWorkspacesForBots({ bots, events }: RuntimeParts): void {
  followWorktreeLifecycleForBots(
    (listener) => events.onWorktreeLifecycle(listener),
    bots.botChangeNotices,
    (worktreeId) => {
      const index = bots.botChatTreeIndex
      const find = () => bots.botOfWorkspace(worktreeId) ?? index?.botOfWorktree(worktreeId)
      // A bot the index has not read yet may own it: read those once; every bot re-reads if one can't be.
      let botId = find()
      if (!botId && index) {
        if (!index.readEveryBot()) {
          return { kinds: ['workers'] }
        }
        botId = find()
      }
      return botId ? { botIds: [botId], kinds: ['workers'] } : null
    }
  )
}
