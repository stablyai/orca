import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** What the voice chat's agent is doing for the call. */
export const voiceTaskStatus = lazyZodSchema(() =>
  z.object({ id: z.string().uuid(), phase: z.enum(['working', 'attention']) })
)
export type VoiceTaskStatus = z.infer<typeof voiceTaskStatus>

export type LiveVoiceTranscript = {
  role: 'user' | 'assistant'
  text: string
  /** Still being spoken. */
  open?: true
}

export const LIVE_VOICE_MODEL = 'gpt-live-1.2'

export function hasLiveVoiceModelMismatch(data: string): boolean {
  try {
    const event: { type?: string; session?: { model?: unknown } } | null = JSON.parse(data)
    const model = event?.session?.model
    return (
      ['session.created', 'session.started', 'session.updated'].includes(event?.type ?? '') &&
      model != null &&
      model !== LIVE_VOICE_MODEL
    )
  } catch {
    return false
  }
}

export function voiceDraftText(turn: LiveVoiceTranscript): string | null {
  return turn.role === 'user' && !turn.open && turn.text.trim() ? turn.text : null
}

/** How long a live call rides out a lost connection before it ends. */
export const LIVE_VOICE_RECOVERY_MS = 15_000
