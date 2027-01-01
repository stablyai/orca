import type { AgentHookSource } from './transport/agent-hook-relay'
import { statusHarnessOf } from '../agent-status/contracts/agent-status-types'
import { isSameAgentProcess } from '../agent-status/process/agent-process-presence'
import * as live from '../agent-session/lifecycle/resume/provider-session-live-settings'
import * as session from '../agent-session/lifecycle/agent-session-resume'
import { readFirstString } from './interactive-tool'
import type { HookListenerState } from './listener-state'
import type { AgentHookEventPayload } from './listener-event'
import * as droid from './providers/droid/droid-worker-sessions'
import { isGrokSubagentEvent } from './providers/grok/grok-tool-fields'
import { isDshSubagentProviderSession } from './providers/dsh/dsh-events'
import { isHermesRootSessionEvent, withHermesPaneSessionId } from './providers/hermes/hermes-events'
import { readString } from './tool-input-preview'
import { readFirstTranscriptRecord } from './transcript-reader'
import * as agy from './providers/antigravity/antigravity-event-rules'
import {
  antigravityTranscriptReadsPrefetched,
  classifyAndCacheAntigravityTranscriptOrigin,
  prefetchedAntigravityTranscriptOrigin,
  type AntigravityTranscriptOrigin
} from './providers/antigravity/antigravity-transcript-prefetch-scope'

export type { AntigravityTranscriptOrigin }

export function hasSeparateHookSessionAdmission(
  source: string | undefined
): source is 'hermes' | 'antigravity' {
  return source === 'hermes' || source === 'antigravity'
}

export function readPaneSessionContext(
  state: HookListenerState,
  source: AgentHookSource,
  envelope: { paneKey: string; hookPayloadRecord: Record<string, unknown> },
  eventName: unknown
) {
  const { paneKey, hookPayloadRecord } = envelope
  const antigravityTranscriptPath =
    source === 'antigravity' && eventName !== agy.ANTIGRAVITY_TUI_CONVERSATION_EVENT
      ? session.readPathFromKeys(hookPayloadRecord, ['transcriptPath', 'transcript_path'])
      : undefined
  const cachedAntigravityOrigin = antigravityTranscriptPath
    ? state.antigravityTranscriptCache.origins.get(antigravityTranscriptPath)
    : undefined
  const antigravityTranscriptOrigin: AntigravityTranscriptOrigin = !antigravityTranscriptPath
    ? 'unknown'
    : (cachedAntigravityOrigin ??
      (antigravityTranscriptReadsPrefetched()
        ? (prefetchedAntigravityTranscriptOrigin(antigravityTranscriptPath) ?? 'unknown')
        : classifyAndCacheAntigravityTranscriptOrigin(
            state,
            antigravityTranscriptPath,
            readFirstTranscriptRecord(antigravityTranscriptPath)
          )))
  const isMainClaudeSessionStart =
    source === 'claude' &&
    eventName === 'SessionStart' &&
    readFirstString(hookPayloadRecord, ['agent_id', 'agentId']) === undefined
  const continuesOwnerSession = isMainClaudeSessionStart && hookPayloadRecord.source === 'clear'
  return {
    providerSession: readPaneProviderSession(
      state,
      source,
      paneKey,
      hookPayloadRecord,
      eventName,
      antigravityTranscriptOrigin,
      continuesOwnerSession || (isMainClaudeSessionStart && hookPayloadRecord.source === 'compact')
    ),
    statusAdmissionSession: hasSeparateHookSessionAdmission(source)
      ? session.extractAgentProviderSession(
          source,
          source === 'hermes'
            ? withHermesPaneSessionId(state, paneKey, hookPayloadRecord)
            : hookPayloadRecord
        )?.id
      : undefined,
    antigravityTranscriptOrigin,
    continuesOwnerSession: continuesOwnerSession ? (true as const) : undefined
  }
}

/** The provider session a hook names for its pane; child agents' hooks never name their own. */
function readPaneProviderSession(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  eventName: unknown,
  antigravityTranscriptOrigin: AntigravityTranscriptOrigin = 'unknown',
  continuesOwnerSession = false
): session.AgentProviderSessionMetadata | null {
  if (
    source === 'mistral-vibe' &&
    (eventName === 'child_turn_start' || eventName === 'child_turn_end')
  ) {
    return state.lastStatusByPaneKey.get(paneKey)?.providerSession ?? null
  }
  if (
    source === 'copilot' &&
    readFirstString(hookPayload, ['agent_id', 'agentId', 'parent_agent_id', 'parentAgentId'])
  ) {
    return null
  }
  if (source === 'codex' && readString(hookPayload, 'agent_id')) {
    return null
  }
  if (source === 'grok' && isGrokSubagentEvent(hookPayload)) {
    // A Grok child's session id is its own; the only child row it emits restates the pane's session.
    const previous = state.lastStatusByPaneKey.get(paneKey)
    return previous?.source === 'grok' ? (previous.providerSession ?? null) : null
  }
  if (
    source === 'hermes' &&
    (!isHermesRootSessionEvent(eventName) ||
      typeof hookPayload.platform !== 'string' ||
      !['cli', 'tui', 'desktop', 'acp'].includes(hookPayload.platform))
  ) {
    return null
  }
  const providerSession = session.extractAgentProviderSession(source, hookPayload)
  if (!providerSession) {
    return null
  }
  if (source === 'droid') {
    const previous = state.lastStatusByPaneKey.get(paneKey)
    const owner = previous?.payload.agentType === 'droid' ? previous.providerSession : undefined
    if (
      owner?.id !== providerSession.id &&
      (droid.isDroidWorkerSession(state, paneKey, providerSession.id) ||
        isDroidSubSession(hookPayload))
    ) {
      // Sub-droids inherit the pane, so a worker's hook keeps the orchestrator's session.
      if (owner) {
        droid.rememberDroidWorkerSession(state, paneKey, providerSession.id)
      }
      return owner ?? null
    }
    if (eventName === 'UserPromptSubmit') {
      droid.openDroidRootTurn(state, paneKey)
    }
  }
  if (source === 'dsh') {
    const owner = isDshSubagentProviderSession(state, paneKey, eventName, providerSession)
    if (owner !== undefined) {
      return owner
    }
  }
  const continued = continuedProviderSession(
    state,
    source,
    paneKey,
    providerSession.id,
    continuesOwnerSession
  )
  if (source === 'antigravity') {
    const resolved = agy.resolveAntigravityPaneSession(
      eventName,
      antigravityTranscriptOrigin,
      providerSession
    )
    if (eventName === agy.ANTIGRAVITY_TUI_CONVERSATION_EVENT) {
      return resolved
    }
    if (!resolved) {
      if (antigravityTranscriptOrigin !== 'unknown' || !continued) {
        return null
      }
      const liveModel = live.readAntigravityLiveModel(hookPayload, continued.model)
      return liveModel && liveModel !== continued.model ? { ...continued, model: liveModel } : null
    }
  }
  const cwd = readAgentCwd(source, hookPayload, continued)
  return {
    ...providerSession,
    ...(cwd ? { cwd } : {}),
    ...live.readHookLiveProviderSettings(source, hookPayload, continued)
  }
}

/** Droid marks a sub-session only in its transcript's first record. */
function isDroidSubSession(hookPayload: Record<string, unknown>): boolean {
  const transcriptPath = session.readPathFromKeys(hookPayload, [
    'transcriptPath',
    'transcript_path'
  ])
  const origin = transcriptPath ? readFirstTranscriptRecord(transcriptPath) : undefined
  return (
    typeof origin === 'object' &&
    origin !== null &&
    'callingSessionId' in origin &&
    typeof origin.callingSessionId === 'string' &&
    origin.callingSessionId.length > 0
  )
}

/** The pane's previous session when this hook continues it; /clear and compact restart Claude in the same process. */
function continuedProviderSession(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  sessionId: string,
  continuesOwnerSession: boolean
): session.AgentProviderSessionMetadata | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  const continues = previous?.providerSession?.id === sessionId || continuesOwnerSession
  // Launch seeds and terminal status rows carry Claude's session without a hook `source`.
  const sameAgent =
    previous?.source === source || (source === 'claude' && previous?.source === undefined)
  return sameAgent && continues ? previous?.providerSession : undefined
}

/** The folder the pane's agent started in. Cursor's cwd belongs to a shell command. */
function readAgentCwd(
  source: AgentHookSource,
  hookPayload: Record<string, unknown>,
  continued: session.AgentProviderSessionMetadata | undefined
): string | undefined {
  if (source === 'mistral-vibe') {
    const reported = session.readPathFromKeys(hookPayload, ['cwd'])
    return hookPayload.hook_event_name === 'session_start' ? reported : (continued?.cwd ?? reported)
  }
  if (source !== 'claude' && source !== 'codex') {
    return undefined
  }
  const reported = session.readPathFromKeys(hookPayload, ['cwd'])
  if (source === 'codex') {
    return continued?.cwd ?? reported
  }
  // Only SessionStart names Claude's launch folder; later hooks follow its Bash tool's `cd`.
  if (hookPayload.hook_event_name !== 'SessionStart') {
    return continued?.cwd
  }
  // A new process runs where it reports, even when its launch seed recorded another folder.
  return hookPayload.source === 'startup' || hookPayload.source === 'resume'
    ? (reported ?? continued?.cwd)
    : (continued?.cwd ?? reported)
}

/** A status correlation may reuse an established owner without publishing a new restore locator. */
function readHookStatusSession(incoming: AgentHookEventPayload): string | undefined {
  return (
    incoming.statusAdmissionSession ??
    incoming.providerSession?.id ??
    (hasSeparateHookSessionAdmission(incoming.agentPresence?.agent) &&
    incoming.agentPresence?.agent === incoming.payload.agentType &&
    !incoming.agentPresence?.ended
      ? incoming.agentPresence?.session
      : undefined)
  )
}

/** Older normalized relays retain some event kinds even after losing the raw ancestry fields. */
export function readHookSessionContext<T extends AgentHookEventPayload>(
  incoming: T,
  fromHook: boolean
) {
  const {
    statusAdmissionSession: _statusAdmissionSession,
    continuesOwnerSession,
    continuesFromSession,
    ...event
  } = incoming
  // Relays use scoped session bytes only to compare this hook, never to initialize ownership.
  const ownershipEvent =
    fromHook && event.agentPresence && hasSeparateHookSessionAdmission(event.agentPresence.agent)
      ? { ...event, agentPresence: { ...event.agentPresence, session: undefined } }
      : event
  const rootEvent =
    fromHook &&
    ((event.payload.agentType === 'copilot' && event.toolAgentId) ||
      (event.payload.agentType === 'hermes' &&
        event.hookEventName !== undefined &&
        !isHermesRootSessionEvent(event.hookEventName)))
      ? { ...ownershipEvent, providerSession: undefined }
      : ownershipEvent
  return {
    event: rootEvent,
    statusAdmissionSession:
      fromHook && hasSeparateHookSessionAdmission(incoming.payload.agentType)
        ? readHookStatusSession(incoming)
        : rootEvent.providerSession?.id,
    continuesOwnerSession: fromHook && continuesOwnerSession === true,
    continuesFromSession:
      fromHook && continuesOwnerSession === true ? continuesFromSession : undefined
  }
}

function keepsAntigravityPreviousRoot(
  incoming: AgentHookEventPayload,
  previous: AgentHookEventPayload,
  incomingSession: string | undefined
): boolean {
  const previousSession = previous.providerSession?.id
  if (incomingSession && previousSession) {
    return incomingSession === previousSession
  }
  const prevProc = previous.agentPresence?.process
  const nextProc = incoming.agentPresence?.process
  return (
    previous.agentPresence?.ended !== true &&
    (!prevProc || !nextProc || isSameAgentProcess(prevProc, nextProc))
  )
}

export function retainHookRootContext(
  incoming: AgentHookEventPayload,
  previous: AgentHookEventPayload | undefined,
  fromHook: boolean,
  sameTerminalOwner: boolean,
  returningProviderSession: session.AgentProviderSessionMetadata | undefined,
  incomingSession?: string
): AgentHookEventPayload {
  const previousRoot =
    previous &&
    previous.payload.agentType === incoming.payload.agentType &&
    ((incoming.payload.agentType === 'codex' && incoming.toolAgentId) ||
      (fromHook &&
        ['copilot', 'hermes', 'antigravity', 'droid'].includes(incoming.payload.agentType ?? '') &&
        sameTerminalOwner &&
        (incoming.payload.agentType !== 'antigravity' ||
          keepsAntigravityPreviousRoot(incoming, previous, incomingSession))))
      ? previous
      : undefined
  const providerSession =
    !incoming.providerSession && (previousRoot?.providerSession ?? returningProviderSession)
  // Claude reports its model only on SessionStart; OSC rows and post-restart hooks keep the saved one.
  const modelSource =
    incoming.payload.agentType === 'codex'
      ? previousRoot
      : statusHarnessOf(incoming.payload) === 'claude' &&
          sameTerminalOwner &&
          previous?.payload.agentType === incoming.payload.agentType
        ? previous
        : undefined
  const model = incoming.payload.model ? undefined : modelSource?.payload.model
  const launchToken = previousRoot?.providerSession ? previousRoot.launchToken : undefined
  return providerSession || model
    ? {
        ...incoming,
        ...(providerSession ? { providerSession, launchToken } : {}),
        payload: model ? { ...incoming.payload, model } : incoming.payload
      }
    : incoming
}
