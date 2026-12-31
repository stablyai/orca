import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { nativeChatTranscriptOuterClass } from '../../appearance/native-chat-appearance-style'

/** A page with more history above it stands at the end, so older rows fill in above without moving it.
 *  It keeps standing there once all of it has loaded; a chat that opens complete starts at the top. */
export function useNativeChatEndStanding(
  hasMore: boolean,
  { pagesHistory, inSheet }: { pagesHistory: boolean; inSheet: boolean },
  transcriptKey: string
): { stands: boolean; outerClass: string; columnClass: string | undefined } {
  const [standingKey, setStandingKey] = useState<string | null>(null)
  if (hasMore && pagesHistory && !inSheet && standingKey !== transcriptKey) {
    setStandingKey(transcriptKey)
  }
  const stands = standingKey === transcriptKey
  return {
    stands,
    outerClass: cn(nativeChatTranscriptOuterClass(inSheet), stands && 'flex min-h-full flex-col'),
    columnClass: stands ? 'mt-auto shrink-0' : undefined
  }
}
