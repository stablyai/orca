// Accumulates live Gemini input/output transcripts and persists finalized turns to the chat journal.

import type { AgentSessionGeminiLiveEvent } from '../../../../shared/agent-session/gemini-live-voice'
import {
  persistGeminiLiveVoiceTranscript,
  type GeminiLiveContextHost
} from './gemini-live-context'

const MAX_CAPTION_CHARS = 2_000

type CaptionBuffer = { itemId: string; text: string }

function boundCaption(text: string): string {
  return text.length <= MAX_CAPTION_CHARS ? text : text.slice(-MAX_CAPTION_CHARS)
}

export class GeminiLiveCaptionTracker {
  private seq = 0
  private user: CaptionBuffer | null = null
  private assistant: CaptionBuffer | null = null

  constructor(
    private readonly host: Pick<
      GeminiLiveContextHost,
      'captureAgentStartDestination' | 'appendAgentStart'
    >,
    private readonly sessionId: string,
    private readonly callId: string,
    private readonly now: () => number,
    private readonly emit: (event: AgentSessionGeminiLiveEvent) => void
  ) {}

  append(role: 'user' | 'assistant', chunk: string, finished: boolean): void {
    if (role === 'user' && this.assistant) {
      this.finalize('assistant')
    } else if (role === 'assistant' && this.user) {
      this.finalize('user')
    }
    const current = this[role] ?? { itemId: `gl-${++this.seq}`, text: '' }
    current.text = boundCaption(current.text + chunk)
    this[role] = current
    if (current.text.trim()) {
      this.emit({
        type: 'transcript',
        itemId: current.itemId,
        role,
        text: current.text.trim(),
        final: finished
      })
    }
    if (finished) {
      this.finalize(role)
    }
  }

  finalize(role: 'user' | 'assistant'): void {
    const current = this[role]
    this[role] = null
    const text = current?.text.trim()
    if (!current || !text) {
      return
    }
    this.emit({ type: 'transcript', itemId: current.itemId, role, text, final: true })
    void persistGeminiLiveVoiceTranscript(this.host, {
      sessionId: this.sessionId,
      callId: this.callId,
      itemId: current.itemId,
      role,
      text,
      observedAt: this.now()
    })
  }

  finalizeAll(): void {
    this.finalize('user')
    this.finalize('assistant')
  }
}
