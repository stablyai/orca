import { useMemo, type ReactNode } from 'react'
import { View } from 'react-native'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatSheetCopyButton } from '../message-actions/MobileNativeChatSheetCopyButton'
import { mobileAgentMessageSheetText } from './mobile-agent-message-sheet-text'

/** A message between agents in its sheet, laid out as a step's: the message, then Copy and the way to
 *  the sender's chat as the sheet's buttons. The header above names the sender and the message's title. */
export function MobileAgentMessageSheetBody({
  text,
  title,
  senders,
  attachments,
  status,
  merged,
  canCopy,
  opener,
  close,
  fontScale,
  onLongPress
}: {
  text: string
  /** The first line the header shows, dropped from the body. */
  title: string | null
  /** Links to each sender, when there are several; one sender is opened by the button instead. */
  senders: ReactNode
  attachments: ReactNode
  status: ReactNode
  merged: ReactNode
  canCopy: boolean
  opener: { label: string; open: () => void } | null
  close: (after?: () => void) => void
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale)
  const body = useMemo(() => mobileAgentMessageSheetText(text, title), [text, title])
  return (
    <>
      {senders}
      {attachments}
      {body ? (
        <MobileNativeChatMarkdown
          content={body}
          tone="reply"
          rangeSelectable
          {...prose}
          onLongPress={onLongPress}
        />
      ) : null}
      {status}
      {merged}
      {canCopy || opener ? (
        <View style={styles.actions}>
          {canCopy ? (
            <View style={styles.action}>
              <MobileNativeChatSheetCopyButton
                label={t('chat.message.copyMessage', 'Copy message')}
                text={body || text}
              />
            </View>
          ) : null}
          {opener ? (
            <View style={styles.action}>
              {/* The chat opens once the sheet is gone, so the two never cross. */}
              <SheetPrimaryButton label={opener.label} onPress={() => close(opener.open)} />
            </View>
          ) : null}
        </View>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  actions: { flexDirection: 'row', gap: spacing.sm, paddingTop: spacing.md },
  action: { flex: 1 }
}))
