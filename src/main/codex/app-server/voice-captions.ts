import type { LiveVoiceTranscript } from '../../../shared/agent-session/live-voice'

const MAX_TURNS = 24
const MAX_TEXT = 2048

/** Transcription can put a gap before punctuation or open mid-sentence. A dot before a lower-case
 *  or all-capitals word is left alone: it may be a name like .env or .NET. */
export function tidySpeech(text: string): string {
  return text
    .trim()
    .replace(/^(?:[,.!?]+\s+)+/, '')
    .replace(/\s+(?!\.\p{Lu}{2})([,.!?])(\p{Lu})/gu, '$1 $2')
    .replace(/\s+([,.!?])(?=\s|$)/g, '$1')
}

/** Captions as words are heard. The service closes a turn only when someone speaks again. */
export class VoiceCaptions {
  private readonly turns: LiveVoiceTranscript[] = []

  add(role: LiveVoiceTranscript['role'], delta: string) {
    const last = this.turns.at(-1)
    if (last?.role === role && last.open) {
      last.text = (last.text + delta).slice(0, MAX_TEXT)
    } else if (delta.trim()) {
      this.push({ role, text: delta.slice(0, MAX_TEXT), open: true })
    }
  }

  finish(role: LiveVoiceTranscript['role'], text: string) {
    const open = this.turns.filter((turn) => turn.role === role && turn.open)
    for (const turn of open) {
      delete turn.open
    }
    if (!text.trim()) {
      return
    }
    // A final that spans several captions would repeat them, so only a lone one takes its wording.
    if (open.length === 1) {
      open[0].text = text.slice(0, MAX_TEXT)
    } else if (open.length === 0) {
      this.push({ role, text: text.slice(0, MAX_TEXT) })
    }
  }

  list(): LiveVoiceTranscript[] {
    return this.turns.map((turn) => ({ ...turn, text: tidySpeech(turn.text) }))
  }

  private push(turn: LiveVoiceTranscript) {
    this.turns.push(turn)
    if (this.turns.length > MAX_TURNS) {
      this.turns.shift()
    }
  }
}
