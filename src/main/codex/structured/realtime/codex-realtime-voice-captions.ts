import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import type { AgentSessionVoiceEvent } from '../../../../shared/agent-session/agent-session-voice-conversation'
import type { CodexVoiceSpokenHistory } from './codex-realtime-voice-spoken-history'

const MAX_CAPTION_CHARS = 2_000
const MAX_TRACKED_CAPTIONS = 16

export type VoiceCaption = { role: 'user' | 'assistant'; text: string }

type CaptionSlot = {
  threadId: string
  captions: Map<string, VoiceCaption>
  /** A rewind undid what this call heard, so speech finalized while it stops is not kept. */
  discardHeard: boolean
}

function boundCaption(text: string): string {
  return text.length > MAX_CAPTION_CHARS ? text.slice(-MAX_CAPTION_CHARS) : text
}

/** Speech Codex finalizes while a call stops still belongs to the next call's context. */
export function hearTranscriptWhileStopping(
  spoken: CodexVoiceSpokenHistory,
  slot: CaptionSlot,
  method: string,
  record: Record<string, unknown>
): void {
  const item = readRecord(record.item)
  const role = readString(item, 'role')
  const text = readString(item, 'text')
  if (
    method === 'thread/realtime/item/completed' &&
    !slot.discardHeard &&
    readString(item, 'type') === 'transcriptSegment' &&
    (role === 'user' || role === 'assistant') &&
    text
  ) {
    spoken.remember(slot.threadId, { role, text: boundCaption(text), atMs: Date.now() })
  }
}

/** Item notifications are Codex's canonical transcript; the flat delta/done pair repeats them. */
export function observeTranscriptCaption(
  spoken: CodexVoiceSpokenHistory,
  slot: CaptionSlot,
  method: string,
  record: Record<string, unknown>,
  emit: (event: AgentSessionVoiceEvent) => void
): void {
  if (method === 'thread/realtime/item/transcript/delta') {
    const itemId = readString(record, 'itemId')
    const caption = itemId ? slot.captions.get(itemId) : undefined
    const delta = readString(record, 'delta')
    if (itemId && caption && delta) {
      caption.text = boundCaption(caption.text + delta)
      emit({ type: 'transcript', itemId, ...caption, final: false })
    }
    return
  }
  if (method !== 'thread/realtime/item/started' && method !== 'thread/realtime/item/completed') {
    return
  }
  const item = readRecord(record.item)
  const itemId = readString(item, 'id')
  const role = readString(item, 'role')
  if (
    readString(item, 'type') !== 'transcriptSegment' ||
    !itemId ||
    (role !== 'user' && role !== 'assistant')
  ) {
    return
  }
  const caption: VoiceCaption = { role, text: boundCaption(readString(item, 'text') ?? '') }
  const final = method === 'thread/realtime/item/completed'
  slot.captions.delete(itemId)
  if (final && caption.text) {
    spoken.remember(slot.threadId, { ...caption, atMs: Date.now() })
  }
  if (!final) {
    slot.captions.set(itemId, caption)
    for (const oldest of slot.captions.keys()) {
      if (slot.captions.size <= MAX_TRACKED_CAPTIONS) {
        break
      }
      slot.captions.delete(oldest)
    }
  }
  emit({ type: 'transcript', itemId, ...caption, final })
}
