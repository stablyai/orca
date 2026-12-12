import { Pressable, Text, View } from 'react-native'
import { AlertCircle, ArrowLeftRight, ChevronDown, ChevronRight } from 'lucide-react-native'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import { pressedStyle, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { useMobileTranslation, useMobileUiLocale } from '../../../i18n/use-mobile-translation'
import { nativeChatCompactionLabel } from './notices/native-chat-notice-copy'
import { harnessSwitchedWords } from './notices/native-chat-notice-line-text'
import { useSharedNowSnapshot } from '../../../hooks/use-now'
import { intlLocaleFor } from '../../../i18n/ui-intl-locale'
import {
  getNativeChatMessageDay,
  getNativeChatMessageTimeFormatter
} from '../../../../../src/shared/native-chat/transcript/messages/native-chat-message-time'
import { useMobileNativeChatDisclosure } from './viewport/mobile-native-chat-disclosure-store'
import { nativeChatCompactionDetails } from '../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { INLINE_TEXT_SELECTION } from '../../../platform/text-selection/inline-text-selection'
import {
  chatRowType,
  scaledType,
  TURN_LINE_HEIGHT
} from './messages/mobile-native-chat-message-styles'
import type { NativeChatNoticeLook } from '../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

/** A boundary's label: 13/18 at the chat's text scale. */
export function dividerType(fontScale: number) {
  return { fontSize: 13 * fontScale, lineHeight: 18 * fontScale }
}

/** A boundary in the conversation: a rule, its label, a rule; a compaction's runs or fails. */
export function MobileNativeChatDivider({
  label,
  sub,
  fontScale,
  state,
  Icon,
  onPress
}: {
  label: string
  /** A second centred line, for what the boundary cost. */
  sub?: string | null
  fontScale: number
  state?: 'running' | 'failed'
  /** A still icon before the label. */
  Icon?: typeof AlertCircle
  /** Opens the full story in a sheet. */
  onPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const failed = state === 'failed'
  const rule = [styles.rule, failed && { backgroundColor: colors.statusRed }]
  const type = dividerType(fontScale)
  const grouped = Boolean(sub) || onPress !== undefined
  const line = (
    <View
      style={[styles.divider, state === 'running' && styles.live]}
      accessibilityRole={grouped ? undefined : 'text'}
      accessibilityLabel={grouped ? undefined : label}
      accessibilityLiveRegion={state === 'running' ? 'polite' : undefined}
    >
      <View style={rule} />
      {state === 'running' ? <LoadingSpinner size={12} color={colors.textMuted} /> : null}
      {failed ? <AlertCircle size={12} color={colors.statusRed} strokeWidth={2} /> : null}
      {Icon && !failed ? <Icon size={12} color={colors.textMuted} strokeWidth={2} /> : null}
      <Text
        style={[
          styles.dividerLabel,
          type,
          failed && { color: colors.statusRed },
          (failed || Icon) && { flexShrink: 1, textAlign: 'center' }
        ]}
      >
        {label}
      </Text>
      <View style={rule} />
    </View>
  )
  if (!grouped) {
    return line
  }
  const body = (
    <>
      {line}
      {sub ? <Text style={[styles.sub, type]}>{sub}</Text> : null}
    </>
  )
  const spoken = [label, sub].filter(Boolean).join(', ')
  return onPress ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      onPress={onPress}
      hitSlop={{ top: spacing.md, bottom: spacing.md }}
      style={({ pressed }) => [styles.boundary, pressed && pressedStyle]}
    >
      {body}
    </Pressable>
  ) : (
    <View accessible accessibilityRole="text" accessibilityLabel={spoken} style={styles.boundary}>
      {body}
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
            <Text
              selectable={INLINE_TEXT_SELECTION}
              style={[styles.dividerLabel, chatRowType(fontScale)]}
            >
              {provenance}
            </Text>
          ) : null}
          {details.before && (
            <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>
              {t('chat.notice.compactionBefore', 'Before · {{countText}} tokens', {
                countText: details.before
              })}
            </Text>
          )}
          {details.after && (
            <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>
              {t('chat.notice.compactionAfter', 'After · {{countText}} tokens', {
                countText: details.after
              })}
            </Text>
          )}
          {details.change && (
            <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>{details.change}</Text>
          )}
          {measurement && (
            <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>{measurement}</Text>
          )}
          {look.summary ? (
            <>
              <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>
                {t('chat.notice.compactionSummary', 'Compaction summary')}
              </Text>
              <Text
                selectable={INLINE_TEXT_SELECTION}
                style={[styles.summary, scaledType(typography.bodySize, fontScale)]}
              >
                {look.summary}
              </Text>
              {look.summaryTruncated && (
                <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>
                  {t(
                    'chat.notice.compactionTruncated',
                    'Only the beginning of the summary was saved.'
                  )}
                </Text>
              )}
            </>
          ) : (
            <Text style={[styles.dividerLabel, chatRowType(fontScale)]}>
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

/** Where the chat switched agent or model: "Opus 4.7 → GPT-6.3 Astra · via CLI · 2:15 PM". */
export function MobileNativeChatHarnessSwitchedDivider({
  look,
  fontScale
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'harness-switched' }>
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const locale = intlLocaleFor(useMobileUiLocale())
  const today = useSharedNowSnapshot(30_000, getNativeChatMessageDay, look.changedBy !== undefined)
  const formatter = getNativeChatMessageTimeFormatter(locale, today)
  const words = harnessSwitchedWords(look, t, {
    short: (at) => formatter.format(at, today.date),
    dated: (at) => formatter.formatDated(at, today.date)
  })
  const label = [styles.dividerLabel, dividerType(fontScale)]
  // Model names truncate so the CLI origin and time stay whole on a narrow phone.
  return (
    <View
      style={[styles.divider, styles.switchDivider]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={words.accessibilityLabel}
    >
      <View style={styles.rule} />
      <View style={styles.switchParts}>
        <SwitchAgentIcon agent={look.fromAgent} />
        <Text style={[label, styles.shrink]} numberOfLines={1}>
          {words.from}
        </Text>
        <Text style={[label, styles.keep]}> → </Text>
        <SwitchAgentIcon agent={look.toAgent} />
        <Text style={[label, styles.shrink, styles.toLabel]} numberOfLines={1}>
          {words.to}
        </Text>
        {words.viaCli ? <Text style={[label, styles.keep]}> · {words.viaCli}</Text> : null}
        {words.time ? <Text style={[label, styles.keep, styles.time]}> · {words.time}</Text> : null}
      </View>
      <View style={styles.rule} />
    </View>
  )
}

function SwitchAgentIcon({ agent }: { agent: string }): React.JSX.Element | null {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  return isTuiAgent(agent) ? (
    <View style={styles.agentIcon}>
      <MobileAgentIcon agentId={agent} size={12} />
    </View>
  ) : null
}

export const mobileNativeChatDividerStylesSheet = themedStyleSheet((colors) => ({
  divider: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  // Live, it holds the live line's 32 pt pitch like the line's other states.
  live: { minHeight: TURN_LINE_HEIGHT },
  boundary: { gap: spacing.xxs },
  label: { flexShrink: 1, textAlign: 'center' },
  details: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.chatPanel },
  summary: { color: colors.textPrimary },
  // Tighter than other dividers so everyday model names fit beside both icons at 390px.
  switchDivider: { gap: spacing.sm },
  rule: { flex: 1, height: 1, backgroundColor: colors.separator },
  dividerLabel: { color: colors.textSecondary, fontWeight: '500' },
  sub: { color: colors.textMuted, textAlign: 'center' },
  switchParts: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  shrink: { flexShrink: 1 },
  keep: { flexShrink: 0 },
  agentIcon: { flexShrink: 0, marginRight: spacing.xxs },
  toLabel: { color: colors.textPrimary, fontWeight: '500' },
  time: { fontVariant: ['tabular-nums'] }
}))
