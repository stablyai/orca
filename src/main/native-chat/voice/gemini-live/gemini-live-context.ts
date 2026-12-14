// Compact session context builder and durable voice transcript persistence for Gemini Live.

import type {
  AgentJournalRenderItem,
  AgentJournalPlainStatusItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import {
  NATIVE_CHAT_VOICE_TRANSCRIPT_PRESENTATIONS,
  nativeChatVoiceTranscriptSpeaker
} from '../../../../shared/native-chat/native-chat-voice-transcript'
import type { StructuredSendObservationHost } from '../../agent-session-wire/delivery/structured-agent-session-send-observation'
import type { StructuredAgentSessionHost } from '../../agent-session-wire/host/structured-agent-session-host'
import type { GeminiLiveContextEntry } from './gemini-live-protocol'

const MAX_HISTORY_ENTRIES = 12
const MAX_ENTRY_CHARS = 600
const MAX_TOTAL_CONTEXT_CHARS = 4_000
const MAX_JOURNAL_PAGE_ITEMS = 60

function trimBounded(text: string, limit: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= limit) {
    return normalized
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function extractMessageText(item: AgentJournalRenderItem): GeminiLiveContextEntry | null {
  if (!isRootAgentJournalItem(item)) {
    return null
  }
  if (item.body.kind === 'message') {
    if (item.body.role !== 'user' && item.body.role !== 'assistant') {
      return null
    }
    const text = item.body.blocks
      .filter((block): block is Extract<typeof block, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text.trim())
      .filter(Boolean)
      .join('\n')
    if (!text) {
      return null
    }
    return { role: item.body.role, text: trimBounded(text, MAX_ENTRY_CHARS) }
  }
  if (item.body.kind === 'status' && typeof item.body.text === 'string') {
    const speaker = nativeChatVoiceTranscriptSpeaker(item.body.presentation)
    if (speaker && item.body.text.trim()) {
      return { role: speaker, text: trimBounded(item.body.text, MAX_ENTRY_CHARS) }
    }
  }
  return null
}

/** Keeps only the newest bounded user/assistant exchanges so Gemini Live starts with clean context. */
export function compactGeminiLiveHistory(
  items: readonly AgentJournalRenderItem[]
): GeminiLiveContextEntry[] {
  const extracted: GeminiLiveContextEntry[] = []
  for (const item of items) {
    const entry = extractMessageText(item)
    if (entry) {
      extracted.push(entry)
    }
  }
  const selected: GeminiLiveContextEntry[] = []
  let totalChars = 0
  for (let i = extracted.length - 1; i >= 0 && selected.length < MAX_HISTORY_ENTRIES; i -= 1) {
    const entry = extracted[i]
    if (totalChars + entry.text.length > MAX_TOTAL_CONTEXT_CHARS && selected.length > 0) {
      break
    }
    totalChars += entry.text.length
    selected.push(entry)
  }
  selected.reverse()
  return selected
}

export type GeminiLiveDelegationHost = StructuredSendObservationHost &
  Pick<
    StructuredAgentSessionHost,
    | 'send'
    | 'waitForSendSettlement'
    | 'cancel'
    | 'subscribeTurnCompletions'
    | 'observeConversationPublications'
  > & {
    deps: {
      store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'>
    }
  }

export type GeminiLiveContextHost = Pick<
  StructuredAgentSessionHost,
  'history' | 'captureAgentStartDestination' | 'appendAgentStart'
>

export async function readGeminiLiveSessionContext(
  host: Pick<GeminiLiveContextHost, 'history'>,
  sessionId: string
): Promise<GeminiLiveContextEntry[]> {
  try {
    const { page } = await host.history({
      sessionId,
      direction: 'tail',
      limit: MAX_JOURNAL_PAGE_ITEMS
    })
    return compactGeminiLiveHistory(page.items)
  } catch {
    return []
  }
}

export async function persistGeminiLiveVoiceTranscript(
  host: Pick<GeminiLiveContextHost, 'captureAgentStartDestination' | 'appendAgentStart'>,
  input: {
    sessionId: string
    callId: string
    itemId: string
    role: 'user' | 'assistant'
    text: string
    observedAt: number
  }
): Promise<void> {
  const trimmed = input.text.trim()
  if (!trimmed) {
    return
  }
  try {
    const destination = await host.captureAgentStartDestination(input.sessionId)
    if (!destination) {
      return
    }
    const body: AgentJournalPlainStatusItem = {
      kind: 'status',
      text: trimmed,
      presentation: NATIVE_CHAT_VOICE_TRANSCRIPT_PRESENTATIONS[input.role]
    }
    await host.appendAgentStart(
      destination,
      {
        messageId: `voice-transcript:gemini-live:${JSON.stringify([input.callId, input.itemId])}`,
        body
      },
      input.observedAt
    )
  } catch {
    // Transcript persistence is best-effort and must not break an active live audio call.
  }
}
