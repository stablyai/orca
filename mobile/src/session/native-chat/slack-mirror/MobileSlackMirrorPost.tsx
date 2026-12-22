// The owner's Orca-typed message on the phone while its Slack post goes or once it failed: a quiet
// caption under the bubble and, for a failed post, a red ! beside it that opens the reason and choices.
import { useState, type ReactNode } from 'react'
import { Alert, Pressable, Text, View } from 'react-native'
import { CircleAlert, Copy, RotateCcw, X } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  ActionSheetModal,
  type ActionSheetAction
} from '../../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError } from '../../../platform/haptics/haptics'
import { pressedStyle, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { slackMirrorPostLine } from '../../../../../src/shared/connectors/slack-mirror-post-line'
import type { SlackMirrorCopy } from '../../../../../src/shared/connectors/slack-mirror-state'
import { mobileNativeChatDisplayCopyText } from '../transcript/messages/mobile-native-chat-display-copy'
import { useMobileSlackMirrorContext } from './use-mobile-slack-mirror'
import { useMobileSlackMirrorCopy } from './mobile-slack-mirror-copy'

const BANG = 22
// The bang and its gap, so the caption ends under the bubble's edge.
const BANG_INSET = BANG + spacing.sm
const FAILED_TITLE: SlackMirrorCopy = {
  key: 'components.native-chat.slackMirror.failed',
  text: 'Not posted to Slack'
}
const FAILED_EMPTY_KEY = 'components.native-chat.slackMirror.failedEmpty'
/** The message's post line, the sheet's sentence for a failure, and whether it is the quiet empty one. */
function useMobileSlackMirrorPostView(messageId: string) {
  const t = useMobileTranslation()
  const mirror = useMobileSlackMirrorContext()
  const line = slackMirrorPostLine(mirror?.link.mirrorPosts?.[messageId])
  if (!mirror || !line) {
    return null
  }
  const reason =
    line.copy.key === FAILED_EMPTY_KEY
      ? t('components.native-chat.slackMirror.reasonEmpty', 'There was nothing to post.')
      : line.copy.key === 'components.native-chat.slackMirror.failedTooLong'
        ? t(
            'components.native-chat.slackMirror.reasonTooLong',
            'The message is too long for Slack.'
          )
        : line.copy.key === 'components.native-chat.slackMirror.failedFile'
          ? t('components.native-chat.slackMirror.reasonFile', 'A file is too large for Slack.')
          : undefined
  return { mirror, line, reason, quiet: line.copy.key === FAILED_EMPTY_KEY }
}

/** The failure sheet's open state, closed once the failure goes, so a later one doesn't open by itself. */
function useOpenWhile(applies: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  if (open && !applies) {
    setOpen(false)
  }
  return [open && applies, setOpen]
}

/** Not posted to Slack: the reason, then Try again (where offered), Copy text and Dismiss. */
function MobileSlackMirrorFailedSheet({
  message,
  visible,
  onClose
}: {
  message: NativeChatMessage
  visible: boolean
  onClose: () => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = useMobileSlackMirrorCopy()
  const clipboard = useClipboardWriter()
  const view = useMobileSlackMirrorPostView(message.id)
  if (!view || view.line.kind !== 'failed') {
    return null
  }
  const { mirror, reason } = view
  const text = mobileNativeChatDisplayCopyText(message)
  const copyText = () => {
    void clipboard.writeText(text).catch((error: unknown) => {
      triggerError()
      Alert.alert(
        t('chat.messageActionsSheet.copyFailed', 'Copy failed'),
        error instanceof Error
          ? error.message
          : t('chat.messageActionsSheet.clipboardRejected', 'The clipboard rejected the text.')
      )
    })
  }
  const actions: ActionSheetAction[] = [
    ...(mirror.link.mirrorBlocked
      ? []
      : [
          {
            id: 'retry',
            label: t('components.native-chat.slackMirror.tryAgain', 'Try again'),
            icon: RotateCcw,
            // After the sheet slides away: the post's new state unmounts it.
            closeBeforePress: true,
            onPress: () => void mirror.post(message.id, 'retry')
          }
        ]),
    // Nothing to copy from a message of only files; an empty write would clear the clipboard.
    ...(text.trim()
      ? [
          {
            id: 'copy',
            label: t('components.native-chat.slackMirror.copyText', 'Copy text'),
            icon: Copy,
            onPress: copyText
          }
        ]
      : []),
    {
      id: 'dismiss',
      label: t('components.native-chat.dismissDeliveryNotice', 'Dismiss'),
      icon: X,
      closeBeforePress: true,
      onPress: () => void mirror.post(message.id, 'dismiss')
    }
  ]
  return (
    <ActionSheetModal
      visible={visible}
      title={say(FAILED_TITLE)}
      message={reason}
      headerIcon={<CircleAlert size={17} strokeWidth={2} color={colors.statusRed} />}
      actions={actions}
      cancelLabel={t('common.cancel', 'Cancel')}
      onClose={onClose}
    />
  )
}

/** Wraps the owner's bubble: a failed post puts a red ! beside it, as messaging apps mark an unsent message. */
export function MobileSlackMirrorPostMark({
  message,
  children
}: {
  message: NativeChatMessage
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const say = useMobileSlackMirrorCopy()
  const view = useMobileSlackMirrorPostView(message.id)
  const failed = view?.line.kind === 'failed' && !view.quiet
  const [open, setOpen] = useOpenWhile(failed)
  if (!view || !failed) {
    return <>{children}</>
  }
  return (
    <>
      <View style={styles.failedRow}>
        {children}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[say(FAILED_TITLE), view.reason].filter(Boolean).join('. ')}
          hitSlop={11}
          onPress={() => setOpen(true)}
          style={({ pressed }) => [styles.bang, pressed && pressedStyle]}
        >
          <Text style={styles.bangText}>!</Text>
        </Pressable>
      </View>
      <MobileSlackMirrorFailedSheet
        message={message}
        visible={open}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

export const slackMirrorPostMarked = (message: NativeChatMessage) =>
  function SlackMirrorPostMarked(bubble: React.JSX.Element): React.JSX.Element {
    return <MobileSlackMirrorPostMark message={message}>{bubble}</MobileSlackMirrorPostMark>
  }

/** Under the owner's bubble: Posting to Slack…, Not posted to Slack, or the quiet nothing-to-post line. */
export function MobileSlackMirrorPostLine({
  message
}: {
  message: NativeChatMessage
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const say = useMobileSlackMirrorCopy()
  const view = useMobileSlackMirrorPostView(message.id)
  const [open, setOpen] = useOpenWhile(view?.line.kind === 'failed' && view.quiet)
  if (!view) {
    return null
  }
  if (view.line.kind === 'posting') {
    return <Text style={styles.caption}>{say(view.line.copy)}</Text>
  }
  if (!view.quiet) {
    return <Text style={[styles.caption, styles.failed]}>{say(FAILED_TITLE)}</Text>
  }
  // No ! for an empty message: Retry and Dismiss open from the line itself.
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        hitSlop={8}
        style={({ pressed }) => pressed && pressedStyle}
      >
        <Text style={styles.caption}>{say(view.line.copy)}</Text>
      </Pressable>
      <MobileSlackMirrorFailedSheet
        message={message}
        visible={open}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  failedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'stretch',
    justifyContent: 'flex-end',
    gap: spacing.sm
  },
  bang: {
    width: BANG,
    height: BANG,
    borderRadius: BANG / 2,
    // The badge red, not statusRed: white on dark statusRed is under 3:1.
    backgroundColor: colors.countBadge,
    alignItems: 'center',
    justifyContent: 'center'
  },
  bangText: {
    color: colors.onCountBadge,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '700',
    textAlign: 'center',
    includeFontPadding: false
  },
  caption: {
    alignSelf: 'flex-end',
    marginTop: spacing.xs,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted
  },
  failed: { marginRight: BANG_INSET, color: colors.statusRed, fontWeight: '500' }
}))
