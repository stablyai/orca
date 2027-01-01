import { createContext, type ReactNode } from 'react'
import type { NativeChatVisualDirective } from '#shared/native-chat/visuals/native-chat-visual-directive'

export type MobileNativeChatVisualRender = (
  directive: NativeChatVisualDirective,
  index: number
) => ReactNode

// Keep rows independent of the WebView frame; null means visuals cannot render here.
export const MobileNativeChatVisualContext = createContext<MobileNativeChatVisualRender | null>(
  null
)

/** Inside a sheet, a page's full-screen drawer is drawn beside the sheet, not within the page's own clipped card.
 *  `done` runs once the drawer has slid away. */
export const MobileNativeChatVisualBesideSheetContext = createContext<
  ((draw: (done: () => void) => ReactNode) => void) | null
>(null)
