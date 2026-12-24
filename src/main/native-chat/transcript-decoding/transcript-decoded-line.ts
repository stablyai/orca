// Kept free of decoders: isolated scanner workers load the stream readers that import this.
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'

/** One transcript line normally yields one message; a batching record (Muse retained frame) may yield several, in order. */
export type NativeChatDecodedLine = NativeChatMessage | readonly NativeChatMessage[] | null

export type NativeChatLineDecoder = ((
  line: string,
  fallbackId: string
) => NativeChatDecodedLine) & {
  /** Seed forward dedup from a reverse snapshot's boundary; stateless decoders omit it. */
  primeFromSnapshot?: (messages: readonly NativeChatMessage[]) => void
  /** Clear per-scan dedup state before an independent reverse snapshot reuses this decoder. */
  resetState?: () => void
}

export type NativeChatDecodedLineObserver = (
  line: string,
  fallbackId: string,
  offset: number,
  decoded: NativeChatDecodedLine
) => void

export function nativeChatDecodedMessages(
  decoded: NativeChatDecodedLine
): readonly NativeChatMessage[] {
  if (decoded === null) {
    return []
  }
  return 'role' in decoded ? [decoded] : decoded
}
