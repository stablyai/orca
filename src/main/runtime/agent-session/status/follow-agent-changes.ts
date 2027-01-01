import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import {
  followAgentPhasesForBots,
  followWorktreeLifecycleForBots
} from '../../../bots/core/bot-change-notices'
import { isOwnerWorkPane } from '../../../bots/team-share/work-person'
import { forgetPairedReads } from '../../../bots/work/bot-paired-handed-agents'
import { publishTerminalAgentAttention } from '../../client/events/terminal-agent-attention-events'
import { resolveOutboundWorkspaceLocation } from '../../events/outbound-webhooks/agent-lifecycle-publisher'
import { getActiveTerminalOrchestrationCorrelation } from '../../orchestration/workers/chat-worker-dispatches'
import { TerminalAgentTurnNews } from '../../push/notifications/terminal-agent-turn-news'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type { RuntimeParts } from '../../parts/runtime-part-list'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  isStatuslessClaude,
  readClaudeHookTurn,
  runsClaude
} from '../../terminal/wait/claude-mail-composer'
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
  // Start persisted outbound webhooks immediately on runtime boot and attach terminal turn news.
  void events.outboundWebhooks.start()
  const prepareTerminalLifecycle = (
    paneKey: string,
    worktreeId: string,
    connectionId: string | null
  ) => {
    if (!events.outboundWebhooks.hasPotentialRecipients()) {
      return null
    }
    const isOwnerPane = agentTransitions.isOwnerWorkPane?.(paneKey, worktreeId) !== false
    if (!isOwnerPane) {
      return null
    }
    const pty = parts.records.getPtyRecordForPaneKey(paneKey)
    const terminalHandle = pty
      ? parts.records.terminalHandles.issuePty(pty)
      : (parts.records.getTerminalHandleForPaneKey(paneKey) ?? undefined)
    const wireWorkspaceId = toWireWorkspaceId(worktreeId)
    const executionHostId = connectionId
      ? getConnectionExecutionHostId(connectionId)
      : LOCAL_EXECUTION_HOST_ID
    const location = resolveOutboundWorkspaceLocation({
      store: host.store,
      rawWorkspaceId: wireWorkspaceId,
      executionHostId
    })
    return {
      paneKey,
      worktreeId,
      workspaceId: location.workspaceId,
      executionHostId: location.executionHostId,
      terminalHandle,
      orchestration: getActiveTerminalOrchestrationCorrelation(
        orchestration.openedDb,
        terminalHandle,
        paneKey
      )
    }
  }
  const publishPreparedTerminalLifecycle = (
    prepared: NonNullable<ReturnType<typeof prepareTerminalLifecycle>>,
    row: Parameters<typeof events.agentLifecycle.publishTerminalNews>[0]['row']
  ): void => {
    events.agentLifecycle.publishTerminalNews({
      hostId: host.runtimeId,
      executionHostId: prepared.executionHostId,
      workspaceId: prepared.workspaceId,
      terminalHandle: prepared.terminalHandle,
      row,
      orchestration: prepared.orchestration
    })
  }
  const terminalLifecycleNews = new TerminalAgentTurnNews({
    readHookRow: (paneKey) => agents.agentTransitions.latestRow(paneKey),
    everyLeadTurn: true,
    prepare: ({ paneKey, worktreeId, row }) => {
      try {
        return prepareTerminalLifecycle(paneKey, worktreeId, row.connectionId)
      } catch (error) {
        console.warn('[outbound-webhooks] Failed to prepare terminal lifecycle event:', error)
        return null
      }
    },
    deliver: (prepared, row) => {
      if (!prepared || !events.outboundWebhooks.hasPotentialRecipients()) {
        return
      }
      try {
        if (agentTransitions.isOwnerWorkPane?.(prepared.paneKey, prepared.worktreeId) === false) {
          return
        }
        publishPreparedTerminalLifecycle(prepared, row)
      } catch (error) {
        console.warn('[outbound-webhooks] Failed to publish terminal lifecycle event:', error)
      }
    },
    stopped: ({ paneKey, worktreeId, row }) => {
      try {
        const prepared = prepareTerminalLifecycle(paneKey, worktreeId, row.connectionId)
        if (!prepared) {
          return
        }
        publishPreparedTerminalLifecycle(prepared, row)
      } catch (error) {
        console.warn(
          '[outbound-webhooks] Failed to publish stopped terminal lifecycle event:',
          error
        )
      }
    },
    setTimer: startUnrefTimeout,
    onHostStop: onHostShutdown
  })
  onHostShutdown(() => terminalLifecycleNews.dispose())
  agentTransitions.subscribeHostLists((change) => {
    try {
      terminalLifecycleNews.observe(change)
    } catch (error) {
      console.warn('[outbound-webhooks] Terminal lifecycle observer failed:', error)
    }
  })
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
function offerMailAtStatuslessTurnEnd(parts: RuntimeParts): void {
  const { agents, records, mail } = parts
  agents.agentTransitions.subscribe((change, row) => {
    if (change.kind !== 'observed') {
      return
    }
    const pty = records.getPtyRecordForPaneKey(change.paneKey)
    if (!pty) {
      return
    }
    // A dismissed row names no agent, and no later report may end the turn it held.
    if (row ? row.agentType === 'claude' : runsClaude(agents.getPaneTerminalAgent(pty.ptyId))) {
      offerMailToStatuslessClaude(parts, pty)
    } else if (
      change.phase !== 'working' &&
      agents.tuiIdleEvidenceSource.getHookTurn?.(pty.ptyId, 'kimi')?.state === 'done'
    ) {
      mail.deliverPendingMessagesForPty(pty.ptyId)
    }
  })
}

/** Goes by Claude's own turn: background work it left keeps the pane's phase working. */
function offerMailToStatuslessClaude(
  { agents, records, mail }: RuntimeParts,
  pty: RuntimePtyWorktreeRecord
): void {
  if (!isStatuslessClaude(pty)) {
    return
  }
  const { ptyId } = pty
  const turn = readClaudeHookTurn(ptyId, agents.tuiIdleEvidenceSource)
  if (turn?.state === 'working') {
    // The last turn's ready screen must not vouch for this one.
    agents.screenIdle.release(ptyId, null)
    return
  }
  const handle = records.handleByPtyId.get(ptyId)
  if (turn?.state === 'permission' || !handle) {
    return
  }
  // The handle renews the tries a shell before this Claude used up; the PTY offers every mailbox it holds.
  mail.deliverPendingMessagesForHandle(handle)
  mail.deliverPendingMessagesForPty(ptyId)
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
