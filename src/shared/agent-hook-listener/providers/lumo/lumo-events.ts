import { isRecord } from '../../../agent-status/child-work/agent-status-child-work-value-guards'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload, ToolSnapshot } from '../../listener-event'
import { clearPaneTurnCacheState, type HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { readString, toolUpdate } from '../../tool-input-preview'
import { unwrapLumoPastedText } from './lumo-pasted-text'

const LUMO_TOOLS = new Map([
  ['filesystem__fs_read', { name: 'Read', inputKey: 'path' }],
  ['filesystem__fs_write', { name: 'Write', inputKey: 'path' }],
  ['filesystem__fs_edit', { name: 'Edit', inputKey: 'path' }],
  ['filesystem__fs_search', { name: 'Search', inputKey: 'query' }],
  ['bash__run', { name: 'Bash', inputKey: 'command' }],
  ['web__fetch', { name: 'WebFetch', inputKey: 'url' }]
])

export function extractLumoToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  if (eventName === 'pre_tool') {
    const toolName = readString(hookPayload, 'tool')
    const tool = toolName ? LUMO_TOOLS.get(toolName) : undefined
    return toolUpdate(
      {
        toolName: tool?.name ?? toolName,
        toolInput:
          tool && isRecord(hookPayload.args)
            ? readString(hookPayload.args, tool.inputKey)
            : undefined
      },
      { hasToolInputField: true }
    )
  }
  if (eventName === 'post_tool') {
    return toolUpdate({}, { hasToolInputField: true })
  }
  return eventName === 'turn_end'
    ? { lastAssistantMessage: readString(hookPayload, 'last_message') }
    : {}
}

export function lumoRowAfterInputWaitChange(
  listener: HookListenerState,
  paneKey: string,
  state: 'waiting' | 'working'
): AgentHookEventPayload | null {
  const row = listener.lastStatusByPaneKey.get(paneKey)
  if (
    row?.payload.agentType !== 'lumo' ||
    row.providerSessionOnly ||
    row.restoredUnconfirmed ||
    row.agentPresence?.ended ||
    row.payload.state !== (state === 'waiting' ? 'working' : 'waiting')
  ) {
    return null
  }
  return {
    paneKey,
    tabId: row.tabId,
    worktreeId: row.worktreeId,
    connectionId: row.connectionId,
    providerSession: row.providerSession,
    launchToken: row.launchToken,
    hostTurnRevision: row.hostTurnRevision,
    source: row.source,
    payload: { ...row.payload, state }
  }
}

export function normalizeLumoEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (eventName === 'session_start') {
    clearPaneTurnCacheState(state, paneKey)
    return null
  }
  const resetOnNewTurn = eventName === 'user_prompt'
  const working = resetOnNewTurn || eventName === 'pre_tool' || eventName === 'post_tool'
  if (!working && eventName !== 'turn_end' && eventName !== 'session_end') {
    return null
  }
  const snapshot = resolveToolState(state, paneKey, extractLumoToolFields(eventName, hookPayload), {
    resetOnNewTurn
  })
  const prompt = resolvePrompt(state, paneKey, unwrapLumoPastedText(promptText), { resetOnNewTurn })
  if (eventName === 'session_end') {
    clearPaneTurnCacheState(state, paneKey)
  }
  return normalizeAgentStatusPayload({
    agentType: 'lumo',
    state: working ? 'working' : 'done',
    prompt,
    toolName: working ? snapshot.toolName : undefined,
    toolInput: working ? snapshot.toolInput : undefined,
    lastAssistantMessage: snapshot.lastAssistantMessage
  })
}
