import type {
  AgentConversationRow,
  AgentListResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsResult
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { structuredAgentSessionIdFromTabId } from '../../../shared/agent-session/view/structured-agent-session-tab-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { connectionEvidenceHostId } from '../workspaces/process-listing/runtime-worktree-summary-paths'
import { runtimeWorktreeAgentRowNames } from '../workspaces/process-listing/runtime-worktree-agent-rows'
import type { TerminalRecordsPart } from '../terminal/records/terminal-records-part'
import type { PaneAgentsPart } from '../agent-session/status/pane-agents-part'
import type { RuntimeOrchestrationSenderNames } from '../orchestration/mailbox/senders/runtime-orchestration-sender-names'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { SavedSessionsPart } from '../workspaces/session-hosts/saved-sessions-part'
import type { RpcContext } from '../rpc/core'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { dispatchReadsMail } from '../orchestration/db/dispatch-mailbox-selection'
import { structuredWorkerOwned } from '../orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import { structuredWorkerIdentityFromRow } from '../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

/** `worktree.ps` agent rows as one flat list of chats and terminal agents, oldest state first. */
export function projectAgentConversationList(
  ps: RuntimeWorktreePsResult,
  filter: { worktreeId?: string; state?: AgentStatusState } = {}
): AgentListResult {
  const agents: AgentConversationRow[] = []
  for (const worktree of ps.worktrees) {
    if (filter.worktreeId && worktree.worktreeId !== filter.worktreeId) {
      continue
    }
    for (const row of worktree.agents) {
      if (filter.state && row.state !== filter.state) {
        continue
      }
      // A chat's pane key leads with its tab id.
      const kind = structuredAgentSessionIdFromTabId(row.paneKey) === null ? 'terminal' : 'chat'
      agents.push({
        orcaSessionId: row.orcaSessionId ?? null,
        kind,
        agent: row.agentType,
        state: row.state,
        ...(row.mainAgent ? { mainAgentState: row.mainAgent.state } : {}),
        ...(row.workingMode ? { workingMode: row.workingMode } : {}),
        worktreeId: worktree.worktreeId,
        workspace: worktree.displayName,
        ...(worktree.repo && worktree.workspaceKind !== 'folder-workspace'
          ? { repo: worktree.repo }
          : {}),
        ...(worktree.hostId ? { hostId: worktree.hostId } : {}),
        paneKey: row.paneKey,
        ...(kind === 'terminal' && row.hasLivePty && row.address
          ? { terminalHandle: row.address }
          : {}),
        title: agentConversationTitle(row),
        lastAssistantMessage: row.lastAssistantMessage,
        updatedAt: row.updatedAt
      })
    }
  }
  return {
    agents,
    truncated: ps.truncated,
    ...(ps.hostScope ? { hostScope: ps.hostScope } : {})
  }
}

function localChatSessionId(row: AgentConversationRow): string | null {
  return row.kind === 'chat' && (row.hostId === undefined || row.hostId === LOCAL_EXECUTION_HOST_ID)
    ? row.orcaSessionId
    : null
}

/** The local owner can inspect the same worker pane as dispatch-show. Keep its bearer leaf out of
 *  shared/paired inventory and out of the status feed, which is keyed by the public chat address. */
export function projectAgentConversationWorkerPanes(
  context: Pick<RpcContext, 'runtime' | 'callerScope' | 'plugin'>,
  rows: AgentConversationRow[]
): AgentConversationRow[] {
  if (context.plugin || (context.callerScope && context.callerScope.kind !== 'owner')) {
    return rows
  }
  const sessionIds = rows.flatMap((row) => {
    const id = localChatSessionId(row)
    return id ? [id] : []
  })
  if (sessionIds.length === 0) {
    return rows
  }
  const store = readAgentSessionRecordStore()
  const db = store && context.runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  if (!db) {
    return rows
  }
  const bindings = new Map<string, { paneKey: string; statusPaneKey: string; worktreeId: string }>()
  for (const { sessionId, resource } of db.sessionParties.readSessionPartyRows(sessionIds)) {
    if (
      !resource ||
      resource.ownership_state === 'released' ||
      (resource.release_state !== 'not_requested' && resource.release_state !== 'retained')
    ) {
      continue
    }
    const worker = structuredWorkerIdentityFromRow(resource)
    const dispatch = db.dispatches.getDispatchContextById(resource.owner_dispatch_id)
    if (
      !worker ||
      !dispatch ||
      !dispatchReadsMail(dispatch) ||
      dispatch.assignee_orca_session_id !== sessionId ||
      dispatch.assignee_handle !== worker.handle ||
      dispatch.process_incarnation !== worker.processIncarnation ||
      dispatch.assignee_pane_key !== worker.paneKey
    ) {
      continue
    }
    const running = resolveLineageRunningSession(store, sessionId)
    if (running.kind === 'here' && structuredWorkerOwned(running)) {
      bindings.set(sessionId, {
        paneKey: worker.paneKey,
        statusPaneKey: chatPaneKey(running.sessionId),
        worktreeId: running.record.location.workspaceId
      })
    }
  }
  return rows.flatMap((row) => {
    const sessionId = localChatSessionId(row)
    const binding = sessionId && bindings.get(sessionId)
    if (!binding) {
      return [row]
    }
    // A late status row for a cleared or moved chat is no longer a place this worker runs.
    return binding.statusPaneKey === row.paneKey && binding.worktreeId === row.worktreeId
      ? [{ ...row, paneKey: binding.paneKey }]
      : []
  })
}

/** A listed agent's title: its conversation's name, else its orchestration names. */
function agentConversationTitle(
  names: Pick<RuntimeWorktreeAgentRow, 'taskTitle' | 'displayName'> & {
    conversationName?: string | null
  }
): string | null {
  return names.conversationName ?? names.displayName ?? names.taskTitle
}

/** Where one resolved conversation is open now, from its own keyed status rows: never a listing
 *  of every workspace. A closed chat or a terminal agent with no live or sleeping pane has none. */
export async function agentConversationPlaces(
  runtime: {
    parts: {
      records: Pick<
        TerminalRecordsPart,
        'getTerminalHandleForPaneKey' | 'getTerminalPtyIdForHandle' | 'hasLiveTerminalForPaneKey'
      >
      agents: Pick<PaneAgentsPart, 'getAgentStatusOrchestrationContextForPaneKey'>
      mail: { orchestrationSenderNames: Pick<RuntimeOrchestrationSenderNames, 'agentRowNamer'> }
    }
  },
  sessions: Pick<SavedSessionsPart, 'getWorkspaceLabel'>,
  resolved: ResolvedAgentConversation
): Promise<AgentConversationRow[]> {
  const { orcaSessionId } = resolved
  // One namer per show, as one `worktree.ps` pass names its rows.
  const name = runtime.parts.mail.orchestrationSenderNames.agentRowNamer()
  const tabOf = (status: { paneKey: string; tabId?: string }) =>
    status.tabId ?? parsePaneKey(status.paneKey)?.tabId
  return (await agentConversationStatuses(resolved)).map(({ worktreeId, ...status }) => {
    // The place's own host, from the row's connection evidence, so a same-id workspace on
    // another host never lends its name.
    const hostId = connectionEvidenceHostId(status.connectionId)
    const orchestration = runtime.parts.agents.getAgentStatusOrchestrationContextForPaneKey(
      status.paneKey
    )
    const parent = orchestration?.parentPaneKey
      ? agentHookServer.getPublicStatusSnapshotForPane(orchestration.parentPaneKey)[0]
      : undefined
    const terminalHandle =
      resolved.kind === 'terminal' &&
      runtime.parts.records.hasLiveTerminalForPaneKey(status.paneKey)
        ? runtime.parts.records.getTerminalHandleForPaneKey(status.paneKey)
        : null
    const title = agentConversationTitle(
      runtimeWorktreeAgentRowNames(
        {
          paneKey: status.paneKey,
          tabId: tabOf(status),
          worktreeId,
          ptyId: status.terminalHandle
            ? (runtime.parts.records.getTerminalPtyIdForHandle(status.terminalHandle) ?? undefined)
            : undefined,
          agentType: status.agentType ?? null,
          providerSessionId: status.providerSession?.id
        },
        orchestration,
        parent && { tabId: tabOf(parent) },
        name
      )
    )
    return {
      orcaSessionId,
      kind: resolved.kind,
      agent: status.agentType ?? null,
      state: status.state,
      ...(status.mainAgent ? { mainAgentState: status.mainAgent.state } : {}),
      ...(status.workingMode ? { workingMode: status.workingMode } : {}),
      worktreeId,
      ...(sessions.getWorkspaceLabel(worktreeId, hostId) ?? { workspace: worktreeId }),
      hostId,
      paneKey: status.paneKey,
      ...(terminalHandle ? { terminalHandle } : {}),
      title,
      lastAssistantMessage: status.lastAssistantMessage ?? null,
      updatedAt: status.evidenceObservedAt ?? status.receivedAt
    }
  })
}

/** The conversation's own status rows, one per place it is open now: none when it isn't open. */
async function agentConversationStatuses(resolved: ResolvedAgentConversation) {
  let paneKeys: string[]
  if (resolved.kind === 'chat') {
    // A chat's status row is keyed by the session that runs its conversation now.
    const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
    paneKeys = running.kind === 'here' ? [chatPaneKey(running.sessionId)] : []
  } else {
    // Sleeping panes too, as `agent list` lists them.
    paneKeys = (
      (await agentHookServer.terminalAgentPlaces(resolved.orcaSessionId, {
        includeSleeping: true
      })) ?? []
    ).map((place) => place.paneKey)
  }
  return paneKeys.flatMap((paneKey) =>
    agentHookServer.getPublicStatusSnapshotForPane(paneKey).flatMap((status) => {
      const { worktreeId } = status
      const ours =
        resolved.kind === 'chat'
          ? status.structuredHost !== undefined
          : status.orcaSessionId === resolved.orcaSessionId
      return worktreeId && ours ? [{ ...status, worktreeId }] : []
    })
  )
}
