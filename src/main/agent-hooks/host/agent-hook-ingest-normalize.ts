import type { IncomingHttpHeaders } from 'node:http'
import { mergeAgentHookRequestHeaders } from '../../../shared/agent-hook-listener/hook-envelope'
import { parseAgentHookJson } from '../../../shared/agent-hook-listener/request-body'
import { readFirstString } from '../../../shared/agent-hook-listener/interactive-tool'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  AGENT_TOOL_DECISION_HEADER,
  CLAUDE_PERMISSION_REQUEST_DECISION,
  CLAUDE_PRE_TOOL_USE_DECISION
} from '../../../shared/agent-hook-listener/transport/agent-hook-decision-headers'

export type NormalizedIngestHookRequest =
  | {
      drop: true
    }
  | {
      drop: false
      hookBody: unknown
      decisionHeader?: string
      needsBlockingRpc: boolean
    }

function readHeaderString(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function readStatelessEventName(
  source: AgentHookSource,
  record: Record<string, unknown>,
  hookPayload: Record<string, unknown> | null
): unknown {
  return (
    readFirstString(record, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']) ??
    (hookPayload && 'hook_event_name' in hookPayload ? hookPayload.hook_event_name : undefined) ??
    (hookPayload && 'hookEventName' in hookPayload ? hookPayload.hookEventName : undefined) ??
    (source === 'jcode' && hookPayload && 'event' in hookPayload ? hookPayload.event : undefined)
  )
}

/**
 * Stateless request preparation executed in the ingest host: merges header envelopes, parses
 * nested JSON string payloads off main, drops foreign OpenCode-invoked Claude hooks, and
 * classifies whether the HTTP response must wait for a main-process decision.
 */
export function normalizeIngestHookRequest(
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  pluginPreToolUseDecisionWanted: boolean
): NormalizedIngestHookRequest {
  const merged = mergeAgentHookRequestHeaders(body, headers)
  const decisionHeader = readHeaderString(headers, AGENT_TOOL_DECISION_HEADER)

  if (typeof merged !== 'object' || merged === null || Array.isArray(merged)) {
    return {
      drop: false,
      hookBody: merged,
      ...(decisionHeader !== undefined ? { decisionHeader } : {}),
      needsBlockingRpc: false
    }
  }

  const record = merged as Record<string, unknown>
  let hookBody: Record<string, unknown> = record
  let parsedPayload: Record<string, unknown> | null = null

  const rawPayload = record.payload
  if (typeof rawPayload === 'string') {
    const trimmed = rawPayload.trim()
    if (trimmed.length > 0) {
      try {
        const parsed = parseAgentHookJson(rawPayload)
        if (typeof parsed === 'object' && parsed !== null) {
          parsedPayload = parsed as Record<string, unknown>
          hookBody = { ...record, payload: parsedPayload }
        }
      } catch {
        // Leave malformed string payloads untouched so main's existing rejection/muse handling runs.
      }
    }
  } else if (typeof rawPayload === 'object' && rawPayload !== null) {
    parsedPayload = rawPayload as Record<string, unknown>
  }

  // OpenCode plugins can invoke ~/.claude hooks with OpenCode session ids (`ses_`); drop off main.
  if (
    source === 'claude' &&
    parsedPayload !== null &&
    'session_id' in parsedPayload &&
    typeof parsedPayload.session_id === 'string' &&
    parsedPayload.session_id.startsWith('ses_')
  ) {
    return { drop: true }
  }

  const eventName = readStatelessEventName(source, hookBody, parsedPayload)
  const needsPermissionHold =
    source === 'claude' &&
    decisionHeader === CLAUDE_PERMISSION_REQUEST_DECISION &&
    eventName === 'PermissionRequest'
  const needsPluginDecision =
    pluginPreToolUseDecisionWanted &&
    source === 'claude' &&
    decisionHeader === CLAUDE_PRE_TOOL_USE_DECISION

  return {
    drop: false,
    hookBody,
    ...(decisionHeader !== undefined ? { decisionHeader } : {}),
    needsBlockingRpc: needsPermissionHold || needsPluginDecision
  }
}
