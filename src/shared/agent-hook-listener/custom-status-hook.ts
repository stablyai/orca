// Translates generic `/hook/custom/status/<agentId>` JSON status webhooks into Claude-compatible hook envelopes.

import { isPlainRecord } from '#shared/validation/plain-record'

const WORKING_STATUSES = new Set(['working', 'running', 'busy', 'start', 'tool'])
const WAITING_STATUSES = new Set(['waiting', 'permission', 'approval', 'prompt'])
const QUESTION_STATUSES = new Set(['question', 'ask', 'elicitation'])
const DONE_STATUSES = new Set(['done', 'idle', 'completed', 'complete', 'ready'])
const STOPPED_STATUSES = new Set(['stopped', 'stop', 'interrupted', 'cancelled', 'canceled'])
const ERROR_STATUSES = new Set(['error', 'failed', 'failure'])
const EXIT_STATUSES = new Set(['exit', 'exited', 'session_end', 'ended'])

function readTrimmedString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length > 0) {
        return trimmed
      }
    }
  }
  return undefined
}

function translateStatusPayload(
  payload: Record<string, unknown>,
  turnActive: boolean
): Record<string, unknown> | null {
  // Pass full Claude-format payloads through untouched.
  if (typeof payload.hook_event_name === 'string' && payload.hook_event_name.trim().length > 0) {
    return payload
  }
  const rawStatus = readTrimmedString(payload, ['status', 'state', 'event'])?.toLowerCase()
  if (!rawStatus) {
    return null
  }
  const sessionId = readTrimmedString(payload, ['session_id', 'sessionId'])
  const prompt = readTrimmedString(payload, ['prompt', 'userPrompt'])
  const toolName = readTrimmedString(payload, ['tool_name', 'toolName'])
  const toolInput = payload.tool_input ?? payload.toolInput
  const message = readTrimmedString(payload, [
    'last_assistant_message',
    'lastAssistantMessage',
    'message'
  ])
  const shared: Record<string, unknown> = {
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(prompt ? { prompt } : {})
  }

  if (WORKING_STATUSES.has(rawStatus)) {
    const toolFields = toolName
      ? {
          tool_name: toolName,
          ...(toolInput !== undefined ? { tool_input: toolInput } : {})
        }
      : {}
    // Keep the active turn's prompt and start time when a prompt-less working update arrives mid-turn;
    // start a fresh turn when a prompt is given or the previous turn already finished.
    if (!prompt && turnActive) {
      return { ...shared, ...toolFields, hook_event_name: 'PreToolUse' }
    }
    return { ...shared, ...toolFields, hook_event_name: 'UserPromptSubmit' }
  }
  if (QUESTION_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'Elicitation',
      ...(message ? { message } : {})
    }
  }
  if (WAITING_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'PermissionRequest',
      ...(toolName ? { tool_name: toolName } : {}),
      ...(toolInput !== undefined ? { tool_input: toolInput } : {}),
      ...(message ? { message } : {})
    }
  }
  if (DONE_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'Stop',
      ...(message ? { last_assistant_message: message } : {})
    }
  }
  if (STOPPED_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'Stop',
      is_interrupt: true,
      ...(message ? { last_assistant_message: message } : {})
    }
  }
  if (ERROR_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'StopFailure',
      ...(message ? { error: message, last_assistant_message: message } : {})
    }
  }
  if (EXIT_STATUSES.has(rawStatus)) {
    return {
      ...shared,
      hook_event_name: 'SessionEnd',
      reason: 'prompt_input_exit'
    }
  }
  return null
}

/** Normalizes both header-wrapped (`{ paneKey, payload }`) and flat (`{ paneKey, status }`) webhook bodies. */
export function translateCustomStatusHookBody(
  body: unknown,
  options?: { isTurnActive?: (paneKey: string) => boolean }
): unknown {
  if (!isPlainRecord(body)) {
    return body
  }
  const rawPaneKey = typeof body.paneKey === 'string' ? body.paneKey.trim() : ''
  const turnActive = rawPaneKey ? options?.isTurnActive?.(rawPaneKey) === true : false
  if (isPlainRecord(body.payload)) {
    const translated = translateStatusPayload(body.payload, turnActive)
    return translated ? { ...body, payload: translated } : body
  }
  const translated = translateStatusPayload(body, turnActive)
  if (!translated) {
    return body
  }
  const { paneKey, tabId, launchToken, worktreeId, env, version, agentProcess, tmuxPane } = body
  return {
    ...(paneKey !== undefined ? { paneKey } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
    ...(launchToken !== undefined ? { launchToken } : {}),
    ...(worktreeId !== undefined ? { worktreeId } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(agentProcess !== undefined ? { agentProcess } : {}),
    ...(tmuxPane !== undefined ? { tmuxPane } : {}),
    payload: translated
  }
}
