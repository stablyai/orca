import { vibeTerminalEventName } from './providers/mistral-vibe/vibe-terminal-events'
import { readVibeHostLaunchToken } from './providers/mistral-vibe/vibe-host-launch-tokens'
import { Buffer } from 'node:buffer'
import type { IncomingHttpHeaders } from 'node:http'

import type { AgentHookSource } from './transport/agent-hook-relay'
import type { AgentHookEventPayload } from './listener-event'
import { normalizeAgentStatusPayload } from '../agent-status/contracts/agent-status-types'
import { parsePaneKey } from '../workspace-layout/stable-pane-id'
import { MAX_PANE_KEY_LEN, warnOnHookEnvOrVersionMismatch } from './listener-limits'
import type { HookListenerState } from './listener-state'
import { parseAgentHookJson } from './request-body'
import { readFirstString } from './interactive-tool'
import { readString } from './tool-input-preview'
import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from './providers/antigravity/antigravity-event-rules'

// Known process-exit reasons end the agent's presence; /clear, /resume and unknown reasons do not.
// 'other' is a signal's end (a host power-off's SIGTERM, #9827) and `claude -p` finishing alike.
const CLAUDE_EXIT_SESSION_END_REASONS = new Set([
  'prompt_input_exit',
  'logout',
  'other',
  'bypass_permissions_disabled'
])
// Only a user's quit or logout ends the conversation, retiring the pane's saved resume.
const CLAUDE_USER_END_SESSION_END_REASONS = new Set(['prompt_input_exit', 'logout'])

/** A main agent's SessionEnd that ends its process, not a subagent's or a session switch. */
export function isProcessExitSessionEnd(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): boolean {
  const reason = readString(hookPayload, 'reason')
  return (
    eventName === 'SessionEnd' &&
    !readString(hookPayload, 'agent_id') &&
    reason !== undefined &&
    CLAUDE_EXIT_SESSION_END_REASONS.has(reason)
  )
}

/** A main agent's SessionEnd for a user ending the conversation, not a signal or `claude -p`. */
export function isUserEndedSessionEnd(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): boolean {
  const reason = readString(hookPayload, 'reason')
  return (
    isProcessExitSessionEnd(eventName, hookPayload) &&
    reason !== undefined &&
    CLAUDE_USER_END_SESSION_END_REASONS.has(reason)
  )
}

/** Builds a process-exit SessionEnd event from the normalized envelope and fallback payload. */
export function buildProcessExitSessionEndEvent(args: {
  eventName: unknown
  hookPayload: Record<string, unknown>
  paneKey: string
  source: AgentHookSource
  agentType?: string
  launchToken?: string
  tabId?: string
  worktreeId?: string
  providerSession?: AgentHookEventPayload['providerSession']
  agentPresence: NonNullable<AgentHookEventPayload['agentPresence']>
  previousPayload?: AgentHookEventPayload['payload']
}): AgentHookEventPayload | null {
  const payload =
    args.previousPayload ??
    normalizeAgentStatusPayload({
      state: 'done',
      prompt: '',
      agentType: args.agentType ?? args.source
    })
  if (!payload) {
    return null
  }
  return {
    paneKey: args.paneKey,
    source: args.source,
    launchToken: args.launchToken,
    tabId: args.tabId,
    worktreeId: args.worktreeId,
    connectionId: null,
    providerSession: args.providerSession,
    hookEventName: 'SessionEnd',
    agentPresence: { ...args.agentPresence, ended: true as const },
    endedByUser: isUserEndedSessionEnd(args.eventName, args.hookPayload) || undefined,
    payload
  }
}

function readHookHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

function decodeBase64HookHeader(value: string): string | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) {
    return undefined
  }
  const decoded = Buffer.from(value, 'base64').toString('utf8')
  const normalizedInput = value.replace(/=+$/, '')
  const normalizedRoundTrip = Buffer.from(decoded, 'utf8').toString('base64').replace(/=+$/, '')
  return normalizedRoundTrip === normalizedInput ? decoded : undefined
}

function readHookMetadataHeader(
  headers: IncomingHttpHeaders,
  name: string,
  encoding: 'base64' | undefined
): string | undefined {
  const value = readHookHeader(headers, name)
  if (value === undefined) {
    return undefined
  }
  return encoding === 'base64' ? decodeBase64HookHeader(value) : value
}

type HookMetadata = {
  paneKey: string
  tabId?: string
  launchToken?: string
  worktreeId?: string
  env?: string
  version?: string
}

function readPackedHookMetadata(
  headers: IncomingHttpHeaders,
  encoding: 'base64' | undefined
): HookMetadata | null {
  const encoded = readHookHeader(headers, 'x-orca-agent-hook-meta')
  if (encoded === undefined || encoding !== 'base64') {
    return null
  }
  const decoded = decodeBase64HookHeader(encoded)
  if (decoded === undefined) {
    return null
  }
  // POSIX command substitution strips NUL bytes, so use the shell-safe unit separator.
  const fields = decoded.split('\x1f')
  if (fields.length !== 6 || !fields[0]) {
    return null
  }
  const [paneKey, tabId, launchToken, worktreeId, env, version] = fields
  return { paneKey, tabId, launchToken, worktreeId, env, version }
}

/** Rebuilds the canonical envelope for POSIX hooks that carry raw JSON bodies. */
export function mergeAgentHookRequestHeaders(body: unknown, headers: IncomingHttpHeaders): unknown {
  const metadataEncoding =
    readHookHeader(headers, 'x-orca-agent-hook-meta-encoding')?.trim().toLowerCase() === 'base64'
      ? 'base64'
      : undefined
  const metadata = readPackedHookMetadata(headers, metadataEncoding) ?? {
    paneKey: readHookMetadataHeader(headers, 'x-orca-pane-key', metadataEncoding) ?? '',
    tabId: readHookMetadataHeader(headers, 'x-orca-tab-id', metadataEncoding),
    launchToken: readHookMetadataHeader(headers, 'x-orca-launch-token', metadataEncoding),
    worktreeId: readHookMetadataHeader(headers, 'x-orca-worktree-id', metadataEncoding),
    env: readHookMetadataHeader(headers, 'x-orca-agent-hook-env', metadataEncoding),
    version: readHookMetadataHeader(headers, 'x-orca-agent-hook-version', metadataEncoding)
  }
  if (!metadata.paneKey) {
    return body
  }
  return {
    ...metadata,
    agentProcess: readHookHeader(headers, 'x-orca-agent-process'),
    tmuxPane: readHookHeader(headers, 'x-orca-tmux-pane'),
    payload: body
  }
}
function readEnvelopeString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export type ParsedHookEnvelope = {
  record: Record<string, unknown>
  paneKey: string
  hookPayloadRecord: Record<string, unknown>
  eventName: unknown
  tabId?: string
  worktreeId?: string
  launchToken?: string
}

// Why: a Codex hook's payload is parsed before its async rollout prefetch; its normalization takes that parse instead of repeating it.
const prefetchedPayloads = new WeakMap<Record<string, unknown>, { raw: string; payload: unknown }>()

function parseHookPayloadText(raw: string): unknown {
  try {
    return parseAgentHookJson(raw)
  } catch {
    return null
  }
}

/** Parses a hook body's string payload and keeps it for that body's next envelope parse. */
export function parseHookPayloadForPrefetch(body: Record<string, unknown>, raw: string): unknown {
  const payload = parseHookPayloadText(raw)
  prefetchedPayloads.set(body, { raw, payload })
  return payload
}

function takeHookPayload(body: Record<string, unknown>, raw: string): unknown {
  const prefetched = prefetchedPayloads.get(body)
  prefetchedPayloads.delete(body)
  return prefetched?.raw === raw ? prefetched.payload : parseHookPayloadText(raw)
}

/** Validates the transport envelope while preserving warning-before-tab-rejection order. */
export function parseHookEnvelope(
  state: HookListenerState,
  source: AgentHookSource,
  body: unknown,
  expectedEnv: string,
  isReplay = false,
  agentTypeOverride?: string
): ParsedHookEnvelope | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  const record = body as Record<string, unknown>
  const paneKey = typeof record.paneKey === 'string' ? record.paneKey.trim() : ''
  const parsedPaneKey = parsePaneKey(paneKey)
  const rawPayload = record.payload
  // Antigravity may carry a transition with absent stdin; every other provider requires payload.
  const antigravityPayloadAbsent =
    source === 'antigravity' &&
    (rawPayload === undefined || (typeof rawPayload === 'string' && rawPayload.trim() === ''))
  const hookPayload = antigravityPayloadAbsent
    ? {}
    : typeof rawPayload === 'string'
      ? takeHookPayload(record, rawPayload)
      : rawPayload
  if (
    !paneKey ||
    paneKey.length > MAX_PANE_KEY_LEN ||
    !parsedPaneKey ||
    typeof hookPayload !== 'object' ||
    hookPayload === null
  ) {
    return null
  }
  // OpenCode plugins such as oh-my-opencode run ~/.claude hooks, Orca's included, for OpenCode's
  // own turns; Orca's OpenCode plugin already reports those. Claude session ids are UUIDs (#26189).
  if (
    source === 'claude' &&
    !agentTypeOverride &&
    'session_id' in hookPayload &&
    typeof hookPayload.session_id === 'string' &&
    hookPayload.session_id.startsWith('ses_')
  ) {
    return null
  }
  warnOnHookEnvOrVersionMismatch(state, {
    version: readEnvelopeString(record, 'version'),
    env: readEnvelopeString(record, 'env'),
    expectedEnv
  })
  const tabId = readEnvelopeString(record, 'tabId')
  if (tabId && tabId !== parsedPaneKey.tabId) {
    return null
  }
  const eventName =
    readFirstString(record, ['hook_event_name', 'hookEventName', 'hook_type', 'hookType']) ??
    ('hook_event_name' in hookPayload ? hookPayload.hook_event_name : undefined) ??
    ('hookEventName' in hookPayload ? hookPayload.hookEventName : undefined) ??
    // Only jcode uses event for lifecycle; other providers may use it for unrelated data.
    (source === 'jcode' && 'event' in hookPayload ? hookPayload.event : undefined)
  const launchToken = readEnvelopeString(record, 'launchToken')
  const admittedEvent =
    source === 'mistral-vibe'
      ? vibeTerminalEventName(
          hookPayload as Record<string, unknown>,
          state.lastStatusByPaneKey.get(paneKey),
          launchToken,
          isReplay,
          readVibeHostLaunchToken(state, paneKey)
        )
      : eventName
  if (source === 'mistral-vibe' && !admittedEvent) {
    return null
  }
  // A replayed TUI callback carries stale active-conversation state and must never displace live state.
  if (source === 'antigravity' && eventName === ANTIGRAVITY_TUI_CONVERSATION_EVENT && isReplay) {
    return null
  }
  return {
    record,
    paneKey,
    eventName: admittedEvent,
    hookPayloadRecord: hookPayload as Record<string, unknown>,
    tabId,
    worktreeId: readEnvelopeString(record, 'worktreeId'),
    launchToken
  }
}
