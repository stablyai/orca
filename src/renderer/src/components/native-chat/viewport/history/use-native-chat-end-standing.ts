import { useLayoutEffect, type RefObject } from 'react'
import { cn } from '@/lib/class-names'
import { nativeChatTranscriptOuterClass } from '../../appearance/native-chat-appearance-style'

/** A page with more history above it stands at the end, so older rows fill in above without moving it.
 *  Once the last page has loaded it aligns at the top, like a chat that opens complete, so short pages
 *  look the same from one chat to the next instead of latching at the end for the whole visit. */
export function useNativeChatEndStanding(
  hasMore: boolean,
  { pagesHistory, inSheet }: { pagesHistory: boolean; inSheet: boolean },
  columnRef: RefObject<HTMLElement | null>
): { stands: boolean; outerClass: string; columnClass: string | undefined } {
  const stands = hasMore && pagesHistory && !inSheet
  // A held page freezes its free space as an inline top margin; release it once the page no longer stands,
  // so a completed short page aligns at the top instead of keeping the gap above it.
  useLayoutEffect(() => {
    if (!stands) {
      columnRef.current?.style.removeProperty('margin-top')
    }
  }, [stands, columnRef])
  return {
    stands,
    outerClass: cn(nativeChatTranscriptOuterClass(inSheet), stands && 'flex min-h-full flex-col'),
    columnClass: stands ? 'mt-auto shrink-0' : undefined
  }
}
