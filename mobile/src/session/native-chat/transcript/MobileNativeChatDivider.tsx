import { Pressable, StyleSheet, Text, View } from 'react-native'
import { AlertCircle, ArrowLeftRight, ChevronDown, ChevronRight } from 'lucide-react-native'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation, useMobileUiLocale } from '../../../i18n/use-mobile-translation'
import { intlLocaleFor } from '../../../i18n/ui-intl-locale'
import { useMobileNativeChatDisclosure } from './viewport/mobile-native-chat-disclosure-store'
import { nativeChatCompactionDetails } from '../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { INLINE_TEXT_SELECTION } from '../../../platform/text-selection/inline-text-selection'
import { nativeChatCompactionLabel } from './notices/native-chat-notice-copy'
import {
  chatRowType,
  scaledType,
  TURN_LINE_HEIGHT
} from './messages/mobile-native-chat-message-styles'
import type { NativeChatNoticeLook } from '../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

/** A quiet line across the transcript with a label in the middle; a compaction's runs or fails. */
export function MobileNativeChatDivider({
  label,
  fontScale,
  state,
  Icon
}: {
  label: string
  fontScale: number
  state?: 'running' | 'failed'
  /** A still icon before the label. */
  Icon?: typeof AlertCircle
}): React.JSX.Element {
  const mobileNativeChatDividerStyles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const failed = state === 'failed'
  const rule = [mobileNativeChatDividerStyles.rule, failed && { backgroundColor: colors.statusRed }]
  return (
    <View
      style={mobileNativeChatDividerStyles.divider}
      accessibilityRole="text"
      accessibilityLabel={label}
      accessibilityLiveRegion={state === 'running' ? 'polite' : undefined}
    >
      <View style={rule} />
      {state === 'running' ? <LoadingSpinner size={12} color={colors.textMuted} /> : null}
      {failed ? <AlertCircle size={12} color={colors.statusRed} strokeWidth={2} /> : null}
      {Icon && !failed ? <Icon size={12} color={colors.textMuted} strokeWidth={2} /> : null}
      <Text
        style={[
          mobileNativeChatDividerStyles.dividerLabel,
          chatRowType(fontScale),
          failed && { color: colors.statusRed },
          (failed || Icon) && { flexShrink: 1, textAlign: 'center' }
        ]}
      >
        {label}
      </Text>
      <View style={rule} />
    </View>
  )
}

/** A finished compaction with the sizes its provider reported, or the one that failed and why. */
export function MobileNativeChatCompactionDivider({
  look,
  failureText,
  messageId,
  fontScale
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  failureText: string
  messageId?: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useMobileNativeChatDisclosure(
    messageId ? `compaction:${messageId}` : undefined,
    false
  )
  if (look.failure) {
    return <MobileNativeChatDivider label={failureText} fontScale={fontScale} state="failed" />
  }
  const label = nativeChatCompactionLabel(look, t)
  const Icon = open ? ChevronDown : ChevronRight
  const evidence = look.evidence
  const provenance = [
    evidence?.provider,
    evidence?.model,
    look.idle
      ? undefined
      : evidence?.trigger === 'auto'
        ? t('chat.notice.compactionAuto', 'Automatic')
        : evidence?.trigger === 'manual'
          ? t('chat.notice.compactionManual', 'Manual')
          : null,
    evidence?.firstKeptId
      ? t('chat.notice.compactionKept', 'First retained entry · {{entry}}', {
          entry: evidence.firstKeptId
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const measurement = !look.tokensAfter
    ? look.tokensBefore
      ? t('chat.notice.compactionNoAfter', 'After · not reported')
      : null
    : evidence?.measurement === 'usage'
      ? t('chat.notice.compactionUsage', 'Usage at start and last update during compaction')
      : evidence?.measurement === 'estimated'
        ? t('chat.notice.compactionEstimate', 'The size after compaction is estimated.')
        : evidence?.measurement === 'boundary'
          ? t('chat.notice.compactionReported', 'Counts reported at compaction')
          : null
  const details = open ? nativeChatCompactionDetails(look, locale) : null
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.divider}
      >
        <View style={styles.rule} />
        <Icon size={14} color={colors.textMuted} />
        <Text style={[styles.dividerLabel, chatRowType(fontScale), styles.label]}>{label}</Text>
        <View style={styles.rule} />
      </Pressable>
      {details && (
        <View style={styles.details}>
          {provenance ? (
            <Text selectable={INLINE_TEXT_SELECTION} style={styles.dividerLabel}>
              {provenance}
            </Text>
          ) : null}
          {details.before && (
            <Text style={styles.dividerLabel}>
              {t('chat.notice.compactionBefore', 'Before · {{countText}} tokens', {
                countText: details.before
              })}
            </Text>
          )}
          {details.after && (
            <Text style={styles.dividerLabel}>
              {t('chat.notice.compactionAfter', 'After · {{countText}} tokens', {
                countText: details.after
              })}
            </Text>
          )}
          {details.change && <Text style={styles.dividerLabel}>{details.change}</Text>}
          {measurement && <Text style={styles.dividerLabel}>{measurement}</Text>}
          {look.summary ? (
            <>
              <Text style={styles.dividerLabel}>
                {t('chat.notice.compactionSummary', 'Compaction summary')}
              </Text>
              <Text
                selectable={INLINE_TEXT_SELECTION}
                style={[styles.summary, scaledType(typography.bodySize, fontScale)]}
              >
                {look.summary}
              </Text>
              {look.summaryTruncated && (
                <Text style={styles.dividerLabel}>
                  {t(
                    'chat.notice.compactionTruncated',
                    'Only the beginning of the summary was saved.'
                  )}
                </Text>
              )}
            </>
          ) : (
            <Text style={styles.dividerLabel}>
              {t(
                'chat.notice.compactionUnavailable',
                'No readable summary is available for this compaction.'
              )}
            </Text>
          )}
        </View>
      )}
    </View>
  )
}

/** Where Orca moved a limited chat to another saved account. */
export function MobileNativeChatAutomaticSwitchDivider({
  look,
  fontScale
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'automatic-switch' }>
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const label =
    look.from === undefined
      ? t('chat.notice.automaticSwitchMoved', 'Moved to {{account}}', { account: look.to })
      : t(
          'chat.notice.automaticSwitchOnwardMoved',
          "{{from}} isn't signed in. Switched to {{to}}",
          { from: look.from, to: look.to }
        )
  return <MobileNativeChatDivider label={label} fontScale={fontScale} Icon={ArrowLeftRight} />
}

export const mobileNativeChatDividerStylesSheet = themedStyleSheet((colors) => ({
  label: { flexShrink: 1, textAlign: 'center' },
  details: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.chatPanel },
  summary: { color: colors.textPrimary },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: TURN_LINE_HEIGHT
  },
  rule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  dividerLabel: {
    color: colors.textMuted
  }
}))
