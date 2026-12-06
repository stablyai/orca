import { useContext } from 'react'
import { MobileNativeChatQueueAbovePromptContext } from '../../lower-region/mobile-native-chat-lower-region-context'

/** The collapsible box every live-work strip above the composer shares, in Paper tokens on the
 *  composer's card surface. */
export const TRAY_STRIP_CLASS = {
  box: 'overflow-hidden rounded-lg border border-separator bg-card',
  header: 'min-h-9 flex-row items-center gap-2 px-3',
  // A group's name inside the strip: Paper's section header.
  groupLabel: 'pb-0.5'
} as const

/** A strip's outer class, on the same edges as the queue card and the composer or prompt card
 *  below: the composer's 12 pt, or a prompt card's 8 pt in its place. */
export function useTrayStripListClass(): string {
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  return abovePrompt ? 'mx-2 my-1' : 'mx-3 my-1'
}
