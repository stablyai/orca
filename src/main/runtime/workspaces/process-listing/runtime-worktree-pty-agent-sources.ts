import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import {
  pickParsedAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { agentVerdictFields } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isLocalHookConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionIdFromTabId } from '../../../../shared/agent-session/view/structured-agent-session-tab-id'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import { agentAttentionTurnAt } from '../../../../shared/agent-status/presentation/agent-turn-unread'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { isHeldRestoredPermission } from './runtime-hook-agent-row-selection'

export type ConnectedPtyEvidence = {
  tabIds: ReadonlySet<string>
  paneKeys: ReadonlySet<string>
  /** Join status rows to connected PTYs by issued handle; this also rescues rows whose pane binding was cleared. */
  ptyIdByTerminalHandle: ReadonlyMap<string, string>
  /** A pane's handle when exactly one connected PTY holds it; a restored hook row has none of its own. */
  terminalHandleByPaneKey: ReadonlyMap<string, string>
}

/** Join only the host-owned summary of this exact chat, never a remote pane with a similar id. */
function publishedStructuredSummary(
  entry: Pick<
    AgentStatusIpcPayload,
    'tabId' | 'paneKey' | 'worktreeId' | 'connectionId' | 'structuredHost'
  >,
  read: ((sessionId: string) => AgentSessionStatusSummary | undefined) | undefined
) {
  const tabId = entry.tabId
  const sessionId = tabId ? structuredAgentSessionIdFromTabId(tabId) : null
  if (!read || !entry.structuredHost || entry.connectionId !== null || !tabId || !sessionId) {
    return undefined
  }
  if (entry.paneKey !== chatPaneKey(sessionId)) {
    return undefined
  }
  const summary = read(sessionId)
  return summary?.workspaceId === entry.worktreeId ? summary : undefined
}

/** The model the agent itself reported. A chat row's `model` may be the saved pick, so only its
 *  summary can say; a terminal row's comes from the agent's own hooks. */
export function agentReportedModel(
  entry: Parameters<typeof publishedStructuredSummary>[0] & Pick<AgentStatusIpcPayload, 'model'>,
  read: Parameters<typeof publishedStructuredSummary>[1]
): string | undefined {
  return entry.structuredHost
    ? (publishedStructuredSummary(entry, read)?.reportedModel ?? undefined)
    : entry.model
}

/** Admit hook-server rows using their execution-host evidence. */
export function collectRuntimeWorktreePtyAgentSources(args: {
  hookSnapshots: readonly AgentStatusIpcPayload[]
  savedSleepPaneKeys?: ReadonlySet<string>
  readStructuredSummary?: (sessionId: string) => AgentSessionStatusSummary | undefined
  mirroredWorktreeIdByTabId: ReadonlyMap<string, string>
  connectedPtyEvidence: ConnectedPtyEvidence
  /** A chat's /clear root: the Orca session ID its row names. Defaults to this host's records. */
  chatOrcaSessionId?: (sessionId: string) => string
  /** Whether a live PTY's screen may still show the dialog its restored hook row waits on (#35962). */
  screenMayHoldDialog: (ptyId: string) => boolean
}): RuntimeWorktreeAgentSource[] {
  const rowSources = new Map<
    string,
    RuntimeWorktreeAgentSource & { payload: ParsedAgentStatusPayload }
  >()
  let chatOrcaSessionId = args.chatOrcaSessionId
  for (const source of args.hookSnapshots) {
    const identity = source.structuredHost
      ? null
      : paneAgentIdentity({ paneKey: source.paneKey, row: source })
    const entry = source.structuredHost ? source : identity?.status
    if (!entry || identity?.ended || source.providerSessionOnly === true) {
      continue
    }
    const terminalHandle =
      entry.terminalHandle ??
      (entry.structuredHost
        ? undefined
        : args.connectedPtyEvidence.terminalHandleByPaneKey.get(entry.paneKey))
    const ptyId = terminalHandle
      ? args.connectedPtyEvidence.ptyIdByTerminalHandle.get(terminalHandle)
      : undefined
    if (
      entry.restoredUnconfirmed === true &&
      (ptyId === undefined ||
        !isHeldRestoredPermission(entry, {
          screenMayHoldDialog: () => args.screenMayHoldDialog(ptyId)
        }))
    ) {
      continue
    }
    const hookPayload = pickParsedAgentStatusPayload(entry)
    const published = publishedStructuredSummary(entry, args.readStructuredSummary)
    const model = agentReportedModel(entry, args.readStructuredSummary)
    const children = published ? (published.children ?? []) : undefined
    const chatSessionId =
      entry.structuredHost && entry.connectionId === null && entry.tabId
        ? structuredAgentSessionIdFromTabId(entry.tabId)
        : null
    const orcaSessionId =
      entry.orcaSessionId ??
      (chatSessionId
        ? (chatOrcaSessionId ??= createChatOrcaSessionIdResolver())(chatSessionId)
        : undefined)
    rowSources.set(entry.paneKey, {
      paneKey: entry.paneKey,
      status: entry,
      ptyId,
      terminalHandle,
      tabId: entry.tabId,
      worktreeId: entry.worktreeId,
      connectionId: entry.connectionId,
      payload: hookPayload,
      state: entry.state,
      ...(entry.workingMode ? { workingMode: entry.workingMode } : {}),
      agentType: entry.agentType ?? null,
      ...(model ? { model } : {}),
      ...(entry.providerSession?.id ? { providerSessionId: entry.providerSession.id } : {}),
      ...(orcaSessionId ? { orcaSessionId } : {}),
      prompt: entry.prompt,
      lastAssistantMessage: entry.lastAssistantMessage ?? null,
      toolName: entry.toolName ?? null,
      toolInput: entry.toolInput ?? null,
      interrupted: false,
      ...agentVerdictFields(entry),
      stateStartedAt: entry.stateStartedAt,
      ...(entry.state === 'done' &&
      (entry.sessionBoundary === true || entry.attentionTurnAt !== undefined)
        ? { attentionTurnAt: agentAttentionTurnAt(entry) }
        : {}),
      ...(entry.restoredUnconfirmed === true ? { restoredUnconfirmed: true as const } : {}),
      ...(entry.paneSleep || args.savedSleepPaneKeys?.has(entry.paneKey)
        ? { isSleeping: true as const }
        : {}),
      // A replay advances delivery order, not the age of the evidence shown by worktree.ps.
      updatedAt: entry.evidenceObservedAt ?? entry.receivedAt,
      ...(children !== undefined ? { children } : {}),
      ...(published?.botLatestRequest !== undefined
        ? { botLatestRequest: published.botLatestRequest }
        : {}),
      ...(entry.subagents !== undefined ? { subagents: entry.subagents } : {}),
      ...(entry.structuredHost ? { structuredHost: entry.structuredHost } : {}),
      ...(entry.programStatus ? { programStatus: entry.programStatus } : {})
    })
  }
  const sources: RuntimeWorktreeAgentSource[] = []
  for (const source of rowSources.values()) {
    // A chat's hook tabId is its conversation address. Only terminal rows can follow a PTY.
    if (source.structuredHost) {
      sources.push(source)
      continue
    }
    const tabId =
      source.tabId ??
      parsePaneKey(source.paneKey)?.tabId ??
      parseLegacyNumericPaneKey(source.paneKey)?.tabId
    const mirroredWorktreeId = tabId ? args.mirroredWorktreeIdByTabId.get(tabId) : undefined
    const hasLivePty =
      // Resolved only from a connected PTY's handle, so its presence is the liveness evidence.
      source.ptyId !== undefined ||
      args.connectedPtyEvidence.paneKeys.has(source.paneKey) ||
      (tabId !== undefined && args.connectedPtyEvidence.tabIds.has(tabId))
    if (
      tabId !== undefined &&
      mirroredWorktreeId === undefined &&
      isLocalHookConnectionId(source.connectionId) &&
      !hasLivePty
    ) {
      continue
    }
    const worktreeId = mirroredWorktreeId ?? source.worktreeId
    sources.push({ ...source, tabId, worktreeId, ...(hasLivePty ? { hasLivePty: true } : {}) })
  }
  return sources
}
