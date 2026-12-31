import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { worktreeMetaIdentityKey } from '#shared/worktree/identity'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import {
  followAgentPhasesForBots,
  followWorktreeLifecycleForBots
} from '../../../bots/core/bot-change-notices'
import { isOwnerWorkPane } from '../../../bots/team-share/work-person'
import { forgetPairedReads } from '../../../bots/work/bot-paired-handed-agents'
import { publishTerminalAgentAttention } from '../../client/events/terminal-agent-attention-events'
import { sanitizeOutboundWorkspaceId } from '../../events/outbound-webhooks/agent-lifecycle-publisher'
import { getActiveTerminalOrchestrationCorrelation } from '../../orchestration/workers/chat-worker-dispatches'
import { TerminalAgentTurnNews } from '../../push/notifications/terminal-agent-turn-news'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type { RuntimeParts } from '../../parts/runtime-part-list'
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
    const meta = host.store?.getWorktreeMeta?.(wireWorkspaceId)
    const workspaceId = sanitizeOutboundWorkspaceId(
      wireWorkspaceId,
      worktreeMetaIdentityKey(wireWorkspaceId, meta)
    )
    const executionHostId = meta?.hostId ?? (connectionId ? undefined : LOCAL_EXECUTION_HOST_ID)
    return {
      paneKey,
      worktreeId,
      workspaceId,
      executionHostId,
      terminalHandle,
      orchestration: getActiveTerminalOrchestrationCorrelation(
        orchestration.openedDb,
        terminalHandle,
        paneKey
      )
    }
  }
  const terminalLifecycleNews = new TerminalAgentTurnNews({
    readHookRow: (paneKey) => agents.agentTransitions.latestRow(paneKey),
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
        events.agentLifecycle.publishTerminalNews({
          hostId: host.runtimeId,
          executionHostId: prepared.executionHostId,
          workspaceId: prepared.workspaceId,
          terminalHandle: prepared.terminalHandle,
          row,
          orchestration: prepared.orchestration
        })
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
        events.agentLifecycle.publishTerminalNews({
          hostId: host.runtimeId,
          executionHostId: prepared.executionHostId,
          workspaceId: prepared.workspaceId,
          terminalHandle: prepared.terminalHandle,
          row,
          orchestration: prepared.orchestration
        })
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
  offerMailAtKimiTurnEnd(parts)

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

/** A statusless Kimi's turn end reaches no title or OSC 7501 edge, so its hook offers the mail. */
function offerMailAtKimiTurnEnd({ agents, records, mail }: RuntimeParts): void {
  agents.agentTransitions.subscribe((change) => {
    if (change.kind !== 'observed' || change.phase === 'working') {
      return
    }
    const ptyId = records.getPtyRecordForPaneKey(change.paneKey)?.ptyId
    if (ptyId && agents.tuiIdleEvidenceSource.getHookTurn?.(ptyId, 'kimi')?.state === 'done') {
      mail.deliverPendingMessagesForPty(ptyId)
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
