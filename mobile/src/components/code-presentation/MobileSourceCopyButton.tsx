import { useLayoutEffect, useRef, useState } from 'react'
import { Alert, Platform } from 'react-native'
import { Check, Copy } from 'lucide-react-native'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { cn, Pressable } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { ICON_STROKE } from '../../ui/icon'
import { PRESS_OPACITY } from '../../ui/motion'
import { useUiColors } from '../../ui/theme/use-ui-colors'

type CopyFeedback = { status: 'copied'; text: string } | { status: 'failed' }

/** A 32 pt icon box padded out to a 44 pt target: it lays out at 32, so neighbours space from the box.
 *  The page ignores hitSlop, so the padding is the target. */
export const paddedIconButton = {
  width: 32 + 6 * 2,
  height: 32 + 6 * 2,
  margin: -6,
  alignItems: 'center',
  justifyContent: 'center'
} as const

export function MobileSourceCopyButton({
  text,
  accessibilityLabel,
  partial = false,
  padded = false
}: {
  text: string
  accessibilityLabel: string
  partial?: boolean
  /** A 16 pt glyph in a 32 pt box with a 44 pt target, for the chat's reply and code actions. */
  padded?: boolean
}): React.JSX.Element {
  const colors = useUiColors()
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
  const iconColor = failed
    ? colors.dangerText
    : copied
      ? colors.successText
      : colors.mutedForeground
  return (
    <Pressable
      className={
        padded
          ? undefined
          : cn(
              'flex-row items-center justify-center gap-1 rounded-md',
              partial ? 'h-8 w-32 px-2' : 'size-6'
            )
      }
      style={({ pressed }) =>
        padded
          ? [paddedIconButton, pressed && PRESSED]
          : pressed && { backgroundColor: colors.fillPressed }
      }
      hitSlop={padded ? undefined : 10}
      accessibilityRole="button"
      accessibilityLabel={failed ? failureLabel : accessibilityLabel}
      accessibilityLiveRegion={failed ? 'polite' : undefined}
      accessibilityValue={{ text: failed ? failureLabel : copied ? label : undefined }}
      aria-valuetext={failed ? failureLabel : copied ? label : undefined}
      accessibilityState={{ disabled: text.length === 0 }}
      disabled={text.length === 0}
      onPress={() => void copy()}
    >
      <Icon size={16} color={iconColor} strokeWidth={ICON_STROKE} />
      {partial ? (
        <Text variant="caption" tone="muted">
          {label}
        </Text>
      ) : null}
    </Pressable>
  )
}

const PRESSED = { opacity: PRESS_OPACITY } as const
