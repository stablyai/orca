import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { BOTTOM_SEARCH_BAR_FADE } from '../../components/nav-bar/BottomSearchBar'
import { useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { spacing } from '../../theme/mobile-theme'
import {
  SENT_PILL_HEIGHT,
  SentWorkspacePill,
  useSentWorkspaceSheet,
  type TrayActions
} from './SentWorkspacePill'
import { useSentTrayInView, type SentWorkspace } from './sent-workspaces'

/** The workspaces sent from this phone, as one pill right above the search bar. */
export function SentWorkspaceTray({
  bottomInset,
  overSearchBar = false,
  hidden = false,
  sent,
  children,
  ...actions
}: TrayActions & {
  bottomInset: number
  /** The inset is a BottomSearchBar's: the pill takes the room of its fade. */
  overSearchBar?: boolean
  /** Kept mounted out of sight, e.g. in a collapsed sidebar. */
  hidden?: boolean
  sent: readonly SentWorkspace[]
  /** Toasts that share the spot, drawn above the pill. */
  children?: (bottomInset: number) => ReactNode
}) {
  const staying = sent.filter((entry) => !entry.leaving)
  const inView = useAppScreenFocused() && !hidden
  useSentTrayInView(inView)
  const { sheet, ...pill } = useSentWorkspaceSheet(staying, actions)
  const bottom =
    Math.max(0, bottomInset - (overSearchBar ? BOTTOM_SEARCH_BAR_FADE : 0)) + spacing.sm
  return (
    <>
      {sent.length > 0 ? (
        <View pointerEvents="box-none" style={[styles.anchor, { bottom }]}>
          <SentWorkspacePill
            {...pill}
            // Keeps what it said while it fades.
            sent={staying.length > 0 ? staying : sent}
            leaving={staying.length === 0}
            quiet={!inView}
          />
        </View>
      ) : null}
      {sheet}
      {children?.(sent.length > 0 ? bottom + SENT_PILL_HEIGHT : bottomInset)}
    </>
  )
}

const styles = StyleSheet.create({
  // Ends where the bar's + does, which is where the workspace was sent from.
  anchor: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    alignItems: 'flex-end'
  }
})
