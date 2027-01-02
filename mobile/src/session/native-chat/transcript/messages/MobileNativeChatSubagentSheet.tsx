import { useRef } from 'react'
import { ScrollView, type ScrollViewInstance, Text, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { MobileNativeChatSheetLinks } from '../message-actions/MobileNativeChatSheetLinks'
import { SheetTopFade } from '../../../../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'

/** A subagent's sheet: its answer as the host keeps it (or what it is doing), then its role, where it
 *  ran and its tokens. */
export function MobileNativeChatSubagentSheet({
  visible,
  onClose,
  onAfterClose,
  title,
  subtitle,
  text,
  markdown,
  facts,
  fontScale
}: {
  visible: boolean
  onClose: () => void
  onAfterClose?: () => void
  title: string
  subtitle: string
  text: string
  markdown: boolean
  facts: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const list = useRef<ScrollViewInstance>(null)
  const prose = useNativeChatProseText(fontScale)
  return (
    <MobileNativeChatSheetLinks onClose={onClose}>
      <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose}>
        <SheetHeader title={title} subtitle={subtitle || undefined} onClose={onClose} />
        <SheetTopFade list={list} />
        <ScrollView ref={list} style={styles.scroll} contentContainerStyle={styles.body}>
          {text && markdown ? (
            <MobileNativeChatMarkdown {...prose} content={text} tone="reply" rangeSelectable />
          ) : text ? (
            <Text selectable style={styles.text}>
              {text}
            </Text>
          ) : null}
          {facts ? <Text style={styles.facts}>{facts}</Text> : null}
          <View style={styles.end} />
        </ScrollView>
      </BottomDrawer>
    </MobileNativeChatSheetLinks>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { maxHeight: 480 },
  body: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  text: { ...type.body, color: colors.textPrimary },
  facts: { ...type.footnote, color: colors.textMuted },
  end: { height: spacing.lg }
}))
