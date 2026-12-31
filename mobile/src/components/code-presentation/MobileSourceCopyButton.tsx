import { useLayoutEffect, useRef, useState } from 'react'
import { Alert, Platform, Pressable, Text, View } from 'react-native'
import { Check, Copy } from 'lucide-react-native'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ControlSwap } from '../motion/ControlSwap'

type CopyFeedback = { status: 'copied'; text: string } | { status: 'failed' }

/** A 32 pt icon box padded out to a 44 pt target: it lays out at 32, so neighbours space from the box.
 *  The page ignores hitSlop, so the padding is the target. */
export const paddedIconButton = {
  width: spacing.xxl + spacing.xsm * 2,
  height: spacing.xxl + spacing.xsm * 2,
  margin: -spacing.xsm,
  alignItems: 'center',
  justifyContent: 'center'
} as const

const MIRRORED = { transform: [{ scaleX: -1 }] } as const

const CHAT_ACTION_GLYPH = 16
const CHAT_ACTION_GAP = spacing.lg
export const chatActionIcon = {
  size: CHAT_ACTION_GLYPH,
  strokeWidth: 1.5,
  absoluteStrokeWidth: true
} as const
const targetOutset = (44 - CHAT_ACTION_GLYPH) / 2
/** A message action: 44 pt tall and one pitch wide, laid out at its glyph so neighbours never overlap. */
export const chatActionButton = {
  paddingVertical: targetOutset,
  marginVertical: -targetOutset,
  paddingHorizontal: CHAT_ACTION_GAP / 2,
  marginHorizontal: -CHAT_ACTION_GAP / 2
} as const
/** The row's first and last actions reach outward for the rest of their 44 pt. */
export const chatActionStart = { paddingLeft: targetOutset, marginLeft: -targetOutset } as const
export const chatActionEnd = { paddingRight: targetOutset, marginRight: -targetOutset } as const

export function MobileSourceCopyButton({
  text,
  accessibilityLabel,
  partial = false,
  padded = false,
  chatAction = false,
  chatActionFirst = true
}: {
  text: string
  accessibilityLabel: string
  partial?: boolean
  /** A 16 pt glyph in a 32 pt box with a 44 pt target, for a code block's actions. */
  padded?: boolean
  /** An action under a chat message. */
  chatAction?: boolean
  /** No chat action before it, so its target reaches past the row's start. */
  chatActionFirst?: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null)
  const latestAttempt = useRef<{ sourceVersion: number } | null>(null)
  const sourceVersion = useRef(0)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  if (feedback?.status === 'copied' && feedback.text !== text) {
    setFeedback(null)
  }
  useLayoutEffect(
    () => () => {
      latestAttempt.current = null
      if (resetTimer.current !== null) {
        clearTimeout(resetTimer.current)
        resetTimer.current = null
      }
    },
    []
  )
  // Streaming invalidates success feedback, while the pending user action still owns failures.
  useLayoutEffect(() => {
    sourceVersion.current++
    if (feedback?.status !== 'failed' && resetTimer.current !== null) {
      clearTimeout(resetTimer.current)
      resetTimer.current = null
    }
  }, [text])

  const showFeedback = (result: CopyFeedback, attempt: { sourceVersion: number }) => {
    setFeedback(result)
    resetTimer.current = setTimeout(() => {
      resetTimer.current = null
      if (latestAttempt.current === attempt) {
        setFeedback(null)
      }
    }, 1500)
  }

  const copy = async () => {
    if (text.length === 0) {
      return
    }
    const attempt = { sourceVersion: sourceVersion.current }
    latestAttempt.current = attempt
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current)
      resetTimer.current = null
    }
    setFeedback(null)
    try {
      await clipboard.writeText(text)
    } catch (error) {
      if (latestAttempt.current !== attempt) {
        return
      }
      triggerError()
      if (Platform.OS === 'web') {
        showFeedback({ status: 'failed' }, attempt)
      } else {
        Alert.alert(
          translate('components.sourceCopyButton.copyFailed', 'Copy failed'),
          error instanceof Error
            ? error.message
            : translate(
                'components.sourceCopyButton.clipboardRejected',
                'The clipboard rejected the text.'
              )
        )
      }
      return
    }
    if (latestAttempt.current !== attempt || sourceVersion.current !== attempt.sourceVersion) {
      return
    }
    showFeedback({ status: 'copied', text }, attempt)
  }
  const copied = feedback?.status === 'copied' && feedback.text === text
  const failed = feedback?.status === 'failed'
  const label = failed
    ? t('components.sourceCopyButton.failed', 'Failed')
    : copied
      ? partial
        ? t('components.sourceCopyButton.copiedLoaded', 'Copied loaded')
        : t('common.copied', 'Copied')
      : partial
        ? t('components.sourceCopyButton.copyLoaded', 'Copy loaded')
        : t('common.copy', 'Copy')
  const failureLabel = t('components.sourceCopyButton.couldNotCopy', "Couldn't copy")
  const Icon = copied ? Check : Copy
  const iconColor = failed ? colors.statusRed : copied ? colors.statusGreen : colors.textMuted
  return (
    <Pressable
      style={({ pressed }) =>
        chatAction
          ? [chatActionButton, chatActionFirst && chatActionStart, pressed && pressedStyle]
          : padded
            ? [paddedIconButton, pressed && pressedStyle]
            : [styles.button, partial && styles.partial, pressed && styles.pressed]
      }
      hitSlop={padded || chatAction ? undefined : 10}
      accessibilityRole="button"
      accessibilityLabel={failed ? failureLabel : accessibilityLabel}
      accessibilityLiveRegion={failed ? 'polite' : undefined}
      accessibilityValue={{ text: failed ? failureLabel : copied ? label : undefined }}
      aria-valuetext={failed ? failureLabel : copied ? label : undefined}
      accessibilityState={{ disabled: text.length === 0 }}
      disabled={text.length === 0}
      onPress={() => void copy()}
    >
      <ControlSwap swapKey={copied ? 'copied' : 'copy'} icon>
        {/* Copy mirrored, so its back sheet trails to the right. */}
        <View style={copied ? undefined : MIRRORED}>
          <Icon {...(chatAction || padded ? chatActionIcon : { size: 14 })} color={iconColor} />
        </View>
      </ControlSwap>
      {partial ? <Text style={styles.label}>{label}</Text> : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  button: {
    width: 24,
    height: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderRadius: radii.control
  },
  partial: { width: 128, height: 32, paddingHorizontal: spacing.sm },
  pressed: { backgroundColor: colors.bgRaised },
  label: { color: colors.textMuted, fontSize: typography.metaSize }
}))
