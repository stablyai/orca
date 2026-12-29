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
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError } from '../../../platform/haptics/haptics'
import { pressedStyle, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { slackMirrorPostLine } from '../../../../../src/shared/connectors/slack-mirror-post-line'
import type { SlackMirrorCopy } from '../../../../../src/shared/connectors/slack-mirror-state'
import { chatMetaType } from '../transcript/messages/mobile-native-chat-message-styles'
import { mobileNativeChatDisplayCopyText } from '../transcript/messages/mobile-native-chat-display-copy'
import { useMobileSlackMirrorContext } from './use-mobile-slack-mirror'

const BANG = 22
// The bang and its gap, so the caption ends under the bubble's edge.
const BANG_INSET = BANG + spacing.sm
const FAILED_TITLE: SlackMirrorCopy = {
  key: 'components.native-chat.slackMirror.failed',
  text: 'Not posted to Slack'
}
const FAILED_EMPTY_KEY = 'components.native-chat.slackMirror.failedEmpty'

type PostLine = NonNullable<ReturnType<typeof slackMirrorPostLine>>
type FailureSheet = { reason: string | undefined; open: boolean }

function failureReason(key: SlackMirrorCopy['key'], t: Translate): string | undefined {
  if (key === FAILED_EMPTY_KEY) {
    return t('components.native-chat.slackMirror.reasonEmpty', 'There was nothing to post.')
  }
  if (key === 'components.native-chat.slackMirror.failedTooLong') {
    return t(
      'components.native-chat.slackMirror.reasonTooLong',
      'The message is too long for Slack.'
    )
  }
  if (key === 'components.native-chat.slackMirror.failedFile') {
    return t('components.native-chat.slackMirror.reasonFile', 'A file is too large for Slack.')
  }
  return undefined
}

/** Not posted to Slack: the reason, then Try again (where offered), Copy text and Dismiss. */
function MobileSlackMirrorFailedSheet({
  message,
  sheet,
  onClose,
  onAfterClose
}: {
  message: NativeChatMessage
  sheet: FailureSheet
  onClose: () => void
  onAfterClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const mirror = useMobileSlackMirrorContext()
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
    // Read live: a delivery can unblock the thread while the sheet is open.
    ...(mirror && !mirror.link.mirrorBlocked
      ? [
          {
            id: 'retry',
            label: t('bots.slack.setup.retry', 'Try again'),
            icon: RotateCcw,
            // Sent on the tap, not after the sheet slides away: a dropped connection can unmount the sheet.
            onPress: () => void mirror.post(message.id, 'retry')
          }
        ]
      : []),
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
      onPress: () => void mirror?.post(message.id, 'dismiss')
    }
  ]
  return (
    <ActionSheetModal
      visible={sheet.open}
      title={t(FAILED_TITLE.key, FAILED_TITLE.text)}
      message={sheet.reason}
      headerIcon={<CircleAlert size={17} strokeWidth={2} color={colors.statusRed} />}
      actions={actions}
      cancelLabel={t('common.cancel', 'Cancel')}
      onClose={onClose}
      onAfterClose={onAfterClose}
    />
  )
}

function MobileSlackMirrorPostBang({
  line,
  onOpen,
  children
}: {
  line: PostLine
  onOpen: (reason: string | undefined) => void
  children: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reason = failureReason(line.copy.key, t)
  return (
    <View style={styles.failedRow}>
      {children}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[t(FAILED_TITLE.key, FAILED_TITLE.text), reason]
          .filter(Boolean)
          .join('. ')}
        hitSlop={11}
        onPress={() => onOpen(reason)}
        style={({ pressed }) => [styles.bang, pressed && pressedStyle]}
      >
        <Text style={styles.bangText}>!</Text>
      </Pressable>
    </View>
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
  const mirror = useMobileSlackMirrorContext()
  const line = mirror ? slackMirrorPostLine(mirror.link.mirrorPosts?.[message.id]) : null
  const failureLine = line?.kind === 'failed' && line.copy.key !== FAILED_EMPTY_KEY ? line : null
  const [sheet, setSheet] = useState<FailureSheet | null>(null)
  // Closed once the failure goes, so a later one doesn't open by itself.
  if (sheet?.open && !failureLine) {
    setSheet({ ...sheet, open: false })
  }
  if (!failureLine && !sheet) {
    return <>{children}</>
  }
  return (
    <>
      {failureLine ? (
        <MobileSlackMirrorPostBang
          line={failureLine}
          onOpen={(reason) => setSheet({ reason, open: true })}
        >
          {children}
        </MobileSlackMirrorPostBang>
      ) : (
        children
      )}
      {sheet ? (
        <MobileSlackMirrorFailedSheet
          message={message}
          sheet={sheet}
          onClose={() => setSheet((now) => now && { ...now, open: false })}
          onAfterClose={() => setSheet(null)}
        />
      ) : null}
    </>
  )
}

export const slackMirrorPostMarked = (message: NativeChatMessage) =>
  function SlackMirrorPostMarked(bubble: React.JSX.Element): React.JSX.Element {
    return <MobileSlackMirrorPostMark message={message}>{bubble}</MobileSlackMirrorPostMark>
  }

function MobileSlackMirrorPostLineBody({
  line,
  fontScale,
  onOpenQuiet
}: {
  line: PostLine
  fontScale: number
  onOpenQuiet: (reason: string | undefined) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = (copy: SlackMirrorCopy) => t(copy.key, copy.text, copy.values)
  const caption = [styles.caption, chatMetaType(fontScale)]
  if (line.copy.key === FAILED_EMPTY_KEY) {
    // No ! for an empty message: Retry and Dismiss open from the line itself.
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpenQuiet(failureReason(line.copy.key, t))}
        hitSlop={8}
        style={({ pressed }) => pressed && pressedStyle}
      >
        <Text style={caption}>{say(line.copy)}</Text>
      </Pressable>
    )
  }
  return (
    <Text style={[caption, line.kind === 'failed' && styles.failed]}>
      {say(line.kind === 'failed' ? FAILED_TITLE : line.copy)}
    </Text>
  )
}

/** Under the owner's bubble: Posting to Slack…, Not posted to Slack, or the quiet nothing-to-post line. */
export function MobileSlackMirrorPostLine({
  message,
  fontScale
}: {
  message: NativeChatMessage
  fontScale: number
}): React.JSX.Element | null {
  const mirror = useMobileSlackMirrorContext()
  const line = mirror ? slackMirrorPostLine(mirror.link.mirrorPosts?.[message.id]) : null
  const quietFailure = line?.copy.key === FAILED_EMPTY_KEY ? line : null
  const [sheet, setSheet] = useState<FailureSheet | null>(null)
  // Closed once the failure goes, so a later one doesn't open by itself.
  if (sheet?.open && !quietFailure) {
    setSheet({ ...sheet, open: false })
  }
  if (!line && !sheet) {
    return null
  }
  return (
    <>
      {line ? (
        <MobileSlackMirrorPostLineBody
          line={line}
          fontScale={fontScale}
          onOpenQuiet={(reason) => setSheet({ reason, open: true })}
        />
      ) : null}
      {sheet ? (
        <MobileSlackMirrorFailedSheet
          message={message}
          sheet={sheet}
          onClose={() => setSheet((now) => now && { ...now, open: false })}
          onAfterClose={() => setSheet(null)}
        />
      ) : null}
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
    color: colors.textMuted
  },
  failed: { marginRight: BANG_INSET, color: colors.statusRed, fontWeight: '500' }
}))
