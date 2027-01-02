import { useRef, useState, type RefObject } from 'react'
import { Animated, View, type HostInstance } from 'react-native'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPageBarContext } from '../../../../components/nav-bar/sheet-page-scroll'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useBackClaim } from '../../../../navigation/use-back-claim'
import { layout, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { KEEP_SELECTION_PROPS } from '../../composer/quotes/MobileNativeChatQuoteTab'
import {
  readMobileNativeChatSelectionIn,
  useMobileNativeChatHasSelectionIn
} from '../../composer/quotes/use-mobile-native-chat-selection-quote'
import {
  useNativeChatFontScale,
  useNativeChatProseText
} from '../../preferences/native-chat-text-settings'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'

/** The message sheet's Select text page: the message as the chat draws it, with its words selectable. */
export function MobileNativeChatSelectTextPage({
  text,
  mine,
  onBack,
  onQuote
}: {
  text: string
  mine: boolean
  onBack: () => void
  /** Quotes the selected passage; absent where the message cannot be quoted. */
  onQuote?: (passage: string) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const prose = useNativeChatProseText(useNativeChatFontScale(), mine)
  const bodyRef = useRef<HostInstance>(null)
  useBackClaim(() => {
    onBack()
    return true
  })
  return (
    <>
      <SelectTextHeader bodyRef={bodyRef} onBack={onBack} onQuote={onQuote} />
      <View ref={bodyRef} style={styles.body}>
        <MobileNativeChatMarkdown content={text} tone="reply" rangeSelectable {...prose} />
      </View>
    </>
  )
}

/** Its own component, so a dragged selection handle never redraws the message. */
function SelectTextHeader({
  bodyRef,
  onBack,
  onQuote
}: {
  bodyRef: RefObject<HostInstance | null>
  onBack: () => void
  onQuote?: (passage: string) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const hasSelection = useMobileNativeChatHasSelectionIn(bodyRef)
  const [divider] = useState(() => new Animated.Value(1).interpolate(ALWAYS))
  return (
    // Stays at the top of the sheet while a long message scrolls under it.
    <SheetPageBarContext
      value={{ inset: layout.groupInset, dividerOpacity: divider, onGlass: true }}
    >
      <View {...KEEP_SELECTION_PROPS} style={{ display: 'contents' }}>
        <SheetHeader
          title={t('chat.messageActionsSheet.selectText', 'Select text')}
          onBack={{ label: t('common.back', 'Back'), onPress: onBack }}
          {...(onQuote
            ? {
                trailing: {
                  label: t('chat.selectionQuote.action', 'Quote'),
                  disabled: !hasSelection,
                  onPress: () => {
                    const passage = readMobileNativeChatSelectionIn(bodyRef.current)
                    if (passage) {
                      onQuote(passage)
                    }
                  }
                }
              }
            : {})}
        />
      </View>
    </SheetPageBarContext>
  )
}

const ALWAYS = { inputRange: [0, 1], outputRange: [0, 1] }

const stylesSheet = themedStyleSheet(() => ({
  body: { paddingTop: spacing.md }
}))
