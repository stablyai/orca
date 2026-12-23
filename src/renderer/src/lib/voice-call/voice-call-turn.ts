import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { formatVoiceTurnMessage } from '../../../../shared/voice-call/voice-call-types'
import { callVoiceCallRuntime } from './voice-call-client'

const AGENT_WAIT_TIMEOUT_MS = 120_000
const AGENT_READ_LIMIT = 12

type AgentSendResult =
  | { status: 'accepted'; receipt: { requestId: string; orcaSessionId: string } }
  | { status: 'refused'; code: string; message: string }

type AgentWaitResult =
  | { status: 'done'; outcome: 'success' | 'failure' | 'cancellation' }
  | { status: 'timed_out' | 'unproven' | 'fenced' | 'refused'; message?: string }

type AgentReadEntry =
  | { kind: 'message'; role: string; text: string }
  | { kind: 'tool' | 'approval' | 'question' | 'error'; text?: string }

type AgentReadResult = { entries: AgentReadEntry[] }

export type VoiceCallTurnResult =
  | { status: 'answered'; reply: string | null }
  | { status: 'timed_out' }
  | { status: 'refused'; message: string }

/**
 * Sends one spoken turn through the same `agent.send` path as the composer, so the utterance
 * and the reply persist in the target thread, then reads the assistant reply to speak back.
 */
export async function sendVoiceCallTurn(
  sessionId: string,
  utterance: string
): Promise<VoiceCallTurnResult> {
  const text = formatVoiceTurnMessage(utterance)
  if (!text) {
    return { status: 'answered', reply: null }
  }
  const requestId = createNonSecureContextUuid()
  const send = await callVoiceCallRuntime<AgentSendResult>(
    'agent.send',
    { id: sessionId, text },
    requestId
  )
  if (send.status === 'refused') {
    return { status: 'refused', message: send.message }
  }
  const wait = await callVoiceCallRuntime<AgentWaitResult>('agent.wait', {
    requestId,
    timeoutMs: AGENT_WAIT_TIMEOUT_MS
  })
  if (wait.status === 'refused') {
    return { status: 'refused', message: wait.message ?? 'The agent refused the message.' }
  }
  if (wait.status !== 'done') {
    return { status: 'timed_out' }
  }
  return { status: 'answered', reply: await readLatestAssistantReply(sessionId, text) }
}

async function readLatestAssistantReply(
  sessionId: string,
  voiceText: string
): Promise<string | null> {
  const read = await callVoiceCallRuntime<AgentReadResult>('agent.read', {
    id: sessionId,
    limit: AGENT_READ_LIMIT
  })
  let userIndex = -1
  for (let index = read.entries.length - 1; index >= 0; index -= 1) {
    const entry = read.entries[index]
    if (entry?.kind === 'message' && entry.role === 'user' && entry.text === voiceText) {
      userIndex = index
      break
    }
  }
  const newestAssistant = (from: number): string | null => {
    for (let index = read.entries.length - 1; index >= from; index -= 1) {
      const entry = read.entries[index]
      if (entry?.kind === 'message' && entry.role === 'assistant' && entry.text.trim()) {
        return entry.text.trim()
      }
    }
    return null
  }
  return newestAssistant(userIndex + 1) ?? newestAssistant(0)
}
