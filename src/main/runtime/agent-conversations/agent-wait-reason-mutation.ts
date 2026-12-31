import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentSetWaitReasonResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import { validateAgentWaitReason } from '#shared/agent-status/wait-reason/agent-wait-reason'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  conversationRecordReader,
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../orca-runtime'
import { AgentConversationRefusal } from './agent-conversation-refusal'

export type SetAgentWaitReasonInput = {
  reason: string | null
  sessionId?: string
  terminalHandle?: string
  paneKey?: string
}

function resolveTerminalPaneKey(
  runtime: OrcaRuntimeService,
  terminalHandle: string | undefined,
  paneKey: string | undefined
): { paneKey: string; terminalHandle?: string } | null {
  const { records } = runtime.parts
  if (terminalHandle) {
    const live = records.getLivePtyForHandle(terminalHandle)
    if (live) {
      const [leaf] = records.getLeavesForPty(live.pty.ptyId)
      const resolvedPaneKey =
        (leaf ? records.makeRuntimePaneKey(leaf) : undefined) ??
        records.paneOfPty(live.pty).paneKey ??
        paneKey
      if (resolvedPaneKey) {
        return { paneKey: resolvedPaneKey, terminalHandle }
      }
    }
  }
  if (paneKey) {
    const pty = records.getPtyRecordForPaneKey(paneKey)
    if (pty) {
      const resolvedHandle = records.getTerminalHandleForPaneKey(paneKey) ?? terminalHandle
      return {
        paneKey,
        ...(resolvedHandle ? { terminalHandle: resolvedHandle } : {})
      }
    }
    const existingRows = runtime.parts.host.inputs.getAgentStatusSnapshotForPane?.(paneKey) ?? []
    if (existingRows.length > 0) {
      return { paneKey, ...(terminalHandle ? { terminalHandle } : {}) }
    }
  }
  return null
}

/** Publish or clear the calling agent's temporary external wait reason on its own session/pane. */
export async function setAgentWaitReason(
  runtime: OrcaRuntimeService,
  params: SetAgentWaitReasonInput
): Promise<AgentSetWaitReasonResult> {
  let nextReason: string | null = null
  if (params.reason !== null) {
    const validated = validateAgentWaitReason(params.reason)
    if (!validated.ok) {
      throw new AgentConversationRefusal(CODES.invalidId, validated.error)
    }
    nextReason = validated.value
  }

  if (params.sessionId) {
    const openedStore =
      readAgentSessionRecordStore() ??
      (await runtime.parts.host
        .openAgentSessionRecordStore()
        .then((opened) => (opened ? conversationRecordReader(opened) : null))
        .catch(() => null))
    const resolvedSessionId =
      (openedStore && lineageLiveSession(openedStore, params.sessionId)?.sessionId) ??
      params.sessionId
    const host = getStructuredAgentSessionHost()
    if (
      !host ||
      (!host.hasSession(resolvedSessionId) && !host.readStatusSummary(resolvedSessionId))
    ) {
      throw new AgentConversationRefusal(
        CODES.unknown,
        `No active chat session ${params.sessionId} on this Orca host.`
      )
    }
    const updated = host.setWaitReason(resolvedSessionId, nextReason)
    return {
      targetKind: 'chat',
      sessionId: resolvedSessionId,
      waitReason: updated.waitReason,
      cleared: nextReason === null && updated.changed
    }
  }

  if (params.terminalHandle || params.paneKey) {
    const resolved = resolveTerminalPaneKey(runtime, params.terminalHandle, params.paneKey)
    if (!resolved) {
      throw new AgentConversationRefusal(
        CODES.unknown,
        'No active terminal session found for this caller on this Orca host.'
      )
    }
    const setWaitReasonFn = runtime.parts.host.inputs.setTerminalWaitReason
    if (!setWaitReasonFn) {
      throw new AgentConversationRefusal(
        CODES.unavailable,
        'Terminal wait reasons are not available on this Orca host.'
      )
    }
    const updated = setWaitReasonFn(resolved.paneKey, nextReason)
    return {
      targetKind: 'terminal',
      paneKey: resolved.paneKey,
      ...(resolved.terminalHandle ? { terminalHandle: resolved.terminalHandle } : {}),
      waitReason: updated.waitReason,
      cleared: nextReason === null && updated.changed
    }
  }

  throw new AgentConversationRefusal(
    CODES.invalidId,
    'Could not identify the calling agent session or terminal. Run this command inside an Orca chat or terminal session.'
  )
}
