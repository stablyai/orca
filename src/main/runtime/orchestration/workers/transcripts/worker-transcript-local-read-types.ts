import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTurnEvidence } from '../../../../native-chat/transcript-decoding/transcript-turn-evidence'

export type LocalTranscriptReadSuccess = {
  ok: true
  filePath: string
  sourceFingerprint: string
  boundaryCheckpoint: string
  messages: NativeChatMessage[]
  nextOffset: number
  limited: boolean
  clipping: string[]
  warnings: string[]
  /** An initial page's newest turn marker, from the bytes it decoded. */
  turn?: NativeChatTurnEvidence
}

export type LocalTranscriptPage = Omit<LocalTranscriptReadSuccess, 'boundaryCheckpoint'>

export type LocalTranscriptReadResult =
  | { ok: false; reason: 'source_changed' | 'transcript_unreadable'; warnings: string[] }
  | LocalTranscriptReadSuccess
