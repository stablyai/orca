import { type ReactNode, useRef } from 'react'
import { ScrollView, type ScrollViewInstance, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetTopFade } from '../../../../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatSheetLinks } from '../message-actions/MobileNativeChatSheetLinks'

/** What a one-line row opens: its details in a sheet, as a step's do, never under the row. */
export function MobileNativeChatEventSheet({
  visible,
  onClose,
  onAfterClose,
  title,
  subtitle,
  children
}: {
  visible: boolean
  onClose: () => void
  onAfterClose?: () => void
  title: string
  subtitle?: string
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const list = useRef<ScrollViewInstance>(null)
  return (
    <MobileNativeChatSheetLinks onClose={onClose}>
      <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose}>
        <SheetHeader title={title} subtitle={subtitle || undefined} onClose={onClose} />
        <SheetTopFade list={list} />
        <ScrollView ref={list} style={styles.scroll} contentContainerStyle={styles.body}>
          {children}
          <View style={styles.end} />
        </ScrollView>
      </BottomDrawer>
    </MobileNativeChatSheetLinks>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  scroll: { maxHeight: 520 },
  body: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  end: { height: spacing.lg }
}))
