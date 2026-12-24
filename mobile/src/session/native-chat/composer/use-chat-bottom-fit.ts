import { useContext } from 'react'
import type { ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useShellSideRail } from '../../../layout/use-shell-side-rail'
import { useReleasedSideInset } from '../../../layout/released-side-inset'
import { toggleDuoChatExpanded, useDuoChatExpanded } from '../../duo-chat-width'
import { SessionRowReservesSideStrip, sideStripMargin } from '../../session-side-strip-inset'

export type ChatWidthToggle = { expanded: boolean; onToggle: () => void }

/**
 * Beside the Duo's status column the composer sits at the bottom edge, fitted to the screen
 * corners, and offers to keep the chat clear of the column.
 */
export function useChatBottomFit(keyboardInset: number): {
  bottomInset: number
  bottomPad: number
  composerFit: { fitScreenCorners: boolean; widthToggle: ChatWidthToggle | null }
  /** Collapsed, the transcript keeps clear of the column; the composer keeps its width. */
  transcriptInset: ViewStyle | null
} {
  const insets = useSafeAreaInsets()
  const sideRail = useShellSideRail()
  const released = useReleasedSideInset()
  const expanded = useDuoChatExpanded()
  const reservedByRow = useContext(SessionRowReservesSideStrip)
  const bottomInset = sideRail ? 0 : insets.bottom
  return {
    bottomInset,
    bottomPad: keyboardInset > 0 ? keyboardInset + bottomInset : bottomInset,
    composerFit: {
      fitScreenCorners: sideRail && keyboardInset === 0,
      widthToggle: released && !reservedByRow ? { expanded, onToggle: toggleDuoChatExpanded } : null
    },
    transcriptInset: expanded || reservedByRow ? null : sideStripMargin(released)
  }
}
