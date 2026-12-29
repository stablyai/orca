import { normalizeCompatibleLifecycleEvent } from './providers/compatible-lifecycle-events'

import type { AgentMainAgentStatus } from '../agent-status/lifecycle/main-agent-status'
import type { AgentProcessIdentity } from '../agent-status/process/agent-process-presence'
import type { ParsedAgentStatusPayload } from '../agent-status/contracts/agent-status-types'
import type { AgentHookSource } from './transport/agent-hook-relay'
import { readHostTurnSignals } from './state/agent-hook-turn-end-timing'
import type { AgentHookEventPayload } from './listener-event'
import { readLastCommandCodeUserPromptEntryFromTranscript } from './command-code-transcript'
import { readGrokHomeEnvelope } from './grok-result-discovery'
import { readFirstString } from './interactive-tool'
import type { HookListenerState } from './listener-state'
import type { ExtractedPromptText } from './prompt-fields'
import { isNewTurnEvent } from './provider-event-routing'
import { readJcodeTurnPrompt } from './providers/jcode/jcode-turn-prompt'
import type { AntigravityTranscriptOrigin } from './pane-provider-session'
import { normalizeAntigravityEvent } from './providers/antigravity/antigravity-events'
import { normalizeAmpEvent } from './providers/amp/amp-events'
import { normalizeClaudeEvent } from './providers/claude/claude-events'
import { answerCodexAsyncQuestions } from './providers/codex/codex-async-questions'
import { normalizeCodexEvent } from './providers/codex/codex-events'
import { codexHookEventForEndedTurn } from './providers/codex/codex-ended-turn-event'
import { codexHookEventForEphemeralThread } from './providers/codex/codex-ephemeral-threads'
import { normalizeGeminiEvent } from './providers/gemini/gemini-events'
import { normalizeOpenCodeFamilyEvent } from './providers/opencode-family/opencode-family-events'
import { normalizeCursorEvent } from './providers/cursor/cursor-events'
import { normalizePiCompatibleEvent } from './providers/pi-family/pi-family-events'
import { restatePiFamilyEventName } from './providers/pi-family/pi-subagent-start-event'
import { normalizeDroidEvent } from './providers/droid/droid-events'
import { normalizeCommandCodeEvent } from './providers/command-code/command-code-events'
import { normalizeGrokEvent } from './providers/grok/grok-events'
import { normalizeCopilotEvent } from './providers/copilot/copilot-events'
import { normalizeHermesEvent } from './providers/hermes/hermes-events'
import { normalizeDevinEvent } from './providers/devin/devin-events'
import { normalizePolytokenEvent } from './providers/polytoken/polytoken-events'
import { normalizeKimiEvent } from './providers/kimi/kimi-events'
import { normalizeMuseEvent } from './providers/muse/muse-events'
import { normalizeDshEvent } from './providers/dsh/dsh-events'
import { normalizeZCodeEvent } from './providers/zcode/zcode-events'
import { normalizeJcodeEvent } from './providers/jcode/jcode-events'
import { normalizeKiroEvent } from './providers/kiro/kiro-events'

export type ProviderDispatchResult = {
  payload: ParsedAgentStatusPayload | null
  resolvedPromptText: string
  answeredQuestion: boolean
  promptInteractionKey?: string
  hasTranscriptPromptEvidence: boolean
  /** The event the payload was normalized as, which a provider may restate (Codex ended turns, Pi subagent starts). */
  eventName: unknown
  hostTurnSignals: Pick<AgentHookEventPayload, 'stopHookActive' | 'nativeTurnKey'>
  /** Full reply text this hook carried, outside the cached tool snapshot; refreshes carry none. */
  replyCandidate: string | undefined
}

/** Exhaustive provider routing with provider-specific transcript locality and attribution. */
export function normalizeProviderEvent(input: {
  state: HookListenerState
  source: AgentHookSource
  eventName: unknown
  promptText: string
  paneKey: string
  hookPayload: Record<string, unknown>
  envelope: Record<string, unknown>
  extractedPrompt: ExtractedPromptText
  previousOpenCodeMainAgent?: AgentMainAgentStatus
  /** A new Claude prompt_id opened the turn on this event. */
  opensTurn?: boolean
  /** First-record transcript classification from readPaneSessionContext for Antigravity hooks. */
  antigravityTranscriptOrigin?: AntigravityTranscriptOrigin
  /** Committed pane rows from the legacy WSL relay, used when the per-provider view lags canonical state. */
  bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
  /** Host-visible process identity for the incoming hook, when reported. */
  incomingProcess?: AgentProcessIdentity
}): ProviderDispatchResult {
  const { state, source, promptText, paneKey, hookPayload, envelope, extractedPrompt } = input
  // Ephemeral side chats share the pane but must not replace its recorded main turn.
  const codexEventName =
    source === 'codex'
      ? codexHookEventForEphemeralThread(state, paneKey, input.eventName, hookPayload)
      : undefined
  let eventName =
    source !== 'codex'
      ? input.eventName
      : codexEventName === undefined
        ? undefined
        : codexHookEventForEndedTurn(state, paneKey, codexEventName, hookPayload)
  let resolvedPromptText = promptText
  let answeredQuestion = false
  let promptInteractionKey: string | undefined
  let hasTranscriptPromptEvidence = false
  let payload: ParsedAgentStatusPayload | null
  state.eventReplyCandidate = undefined

  switch (source) {
    case 'codebuddy':
      payload = normalizeCompatibleLifecycleEvent(
        source,
        state,
        eventName,
        promptText,
        paneKey,
        hookPayload
      )
      break
    case 'claude':
      payload = normalizeClaudeEvent(state, eventName, promptText, paneKey, hookPayload, {
        opensTurn: input.opensTurn,
        childToolsCarryAgentType: true
      })
      break
    case 'codex':
      if (
        eventName === 'UserPromptSubmit' &&
        answerCodexAsyncQuestions(state, paneKey, hookPayload)
      ) {
        answeredQuestion = true
        resolvedPromptText = state.lastPromptByPaneKey.get(paneKey) ?? ''
      }
      payload = normalizeCodexEvent(
        state,
        eventName,
        resolvedPromptText,
        paneKey,
        hookPayload,
        input.eventName
      )
      break
    case 'gemini':
      payload = normalizeGeminiEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'antigravity':
      payload = normalizeAntigravityEvent(state, eventName, promptText, paneKey, hookPayload, {
        transcriptOrigin: input.antigravityTranscriptOrigin,
        bindingStatusByPaneKey: input.bindingStatusByPaneKey,
        incomingProcess: input.incomingProcess
      })
      if (payload && isNewTurnEvent('antigravity', eventName)) {
        resolvedPromptText = promptText || payload.prompt
      }
      break
    case 'amp':
      payload = normalizeAmpEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'opencode':
    case 'opencode2':
    case 'mimo-code': {
      if (extractedPrompt.source === 'role_user_text') {
        const messageId = readFirstString(hookPayload, ['messageID', 'messageId', 'message_id'])
        const prefix = source === 'mimo-code' ? 'mimo-code-message' : `${source}-message`
        promptInteractionKey = messageId ? `${prefix}-${messageId}` : undefined
      }
      payload = normalizeOpenCodeFamilyEvent(
        source,
        state,
        eventName,
        promptText,
        paneKey,
        hookPayload,
        input.previousOpenCodeMainAgent
      )
      break
    }
    case 'cursor':
      payload = normalizeCursorEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'pi':
    case 'omp':
    case 'prime-agent':
      payload = normalizePiCompatibleEvent(
        state,
        source,
        eventName,
        promptText,
        paneKey,
        hookPayload
      )
      eventName = restatePiFamilyEventName(eventName, hookPayload)
      break
    case 'droid':
      payload = normalizeDroidEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'command-code': {
      const transcriptPrompt = readLastCommandCodeUserPromptEntryFromTranscript(
        hookPayload.transcript_path ?? hookPayload.transcriptPath
      )
      hasTranscriptPromptEvidence = transcriptPrompt !== undefined
      promptInteractionKey = transcriptPrompt?.interactionKey
      resolvedPromptText = transcriptPrompt?.text ?? ''
      if (promptText && extractedPrompt.source !== 'message') {
        resolvedPromptText = promptText
      }
      payload = normalizeCommandCodeEvent(
        state,
        eventName,
        resolvedPromptText,
        paneKey,
        hookPayload
      )
      break
    }
    case 'grok':
      payload = normalizeGrokEvent(
        state,
        eventName,
        promptText,
        paneKey,
        hookPayload,
        readGrokHomeEnvelope(envelope)
      )
      break
    case 'copilot':
      payload = normalizeCopilotEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'hermes':
      payload = normalizeHermesEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'devin':
      payload = normalizeDevinEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'qoder-cn':
      payload = normalizeCompatibleLifecycleEvent(
        source,
        state,
        eventName,
        promptText,
        paneKey,
        hookPayload
      )
      break
    case 'qwen-code': {
      const normalized = normalizeClaudeEvent(state, eventName, promptText, paneKey, hookPayload, {
        childToolsCarryAgentType: false
      })
      payload = normalized ? { ...normalized, agentType: 'qwen-code' } : null
      break
    }
    case 'qoder':
      payload = normalizeCompatibleLifecycleEvent(
        'qoder',
        state,
        eventName,
        promptText,
        paneKey,
        hookPayload
      )
      break
    case 'polytoken':
      resolvedPromptText =
        eventName === 'pre_user_prompt' || extractedPrompt.source === 'prompt' ? promptText : ''
      payload = normalizePolytokenEvent(state, eventName, resolvedPromptText, paneKey, hookPayload)
      break
    case 'kimi':
      payload = normalizeKimiEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'muse':
      payload = normalizeMuseEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'dsh':
      payload = normalizeDshEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'zcode':
      payload = normalizeZCodeEvent(state, eventName, promptText, paneKey, hookPayload)
      break
    case 'jcode': {
      const transcriptPrompt = readJcodeTurnPrompt(state, eventName, paneKey, hookPayload)
      // Why: the reader returns null (not undefined) when no journal prompt is
      // recoverable; only a real transcript hit counts as prompt evidence.
      hasTranscriptPromptEvidence = transcriptPrompt !== null
      promptInteractionKey = transcriptPrompt?.interactionKey
      resolvedPromptText = transcriptPrompt?.text ?? ''
      if (promptText && extractedPrompt.source !== 'message') {
        resolvedPromptText = promptText
      }
      payload = normalizeJcodeEvent(state, eventName, resolvedPromptText, paneKey, hookPayload)
      break
    }
    case 'kiro':
      payload = normalizeKiroEvent(state, eventName, promptText, paneKey, hookPayload)
  }
  const replyCandidate = state.eventReplyCandidate
  state.eventReplyCandidate = undefined

  return {
    payload,
    resolvedPromptText,
    answeredQuestion,
    promptInteractionKey,
    hasTranscriptPromptEvidence,
    eventName,
    hostTurnSignals: readHostTurnSignals(source, hookPayload, promptInteractionKey),
    replyCandidate
  }
}
