import { Pressable, Text, View } from 'react-native'
import {
  AlertCircle,
  ArrowLeftRight,
  Minimize2,
  ChevronDown,
  ChevronRight,
  type LucideIcon
} from 'lucide-react-native'
import { MobileEdgeFade } from '../../../components/list/MobileEdgeFade'
import { useWorkingShimmer } from '../../../components/motion/use-working-motion'
import { pressedStyle, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { useMobileTranslation, useMobileUiLocale } from '../../../i18n/use-mobile-translation'
import { nativeChatCompactionWords } from './notices/native-chat-notice-copy'
import { useMobileNativeChatDisclosure } from './viewport/mobile-native-chat-disclosure-store'
import { nativeChatCompactionDetails } from '#shared/native-chat/native-chat-context-usage-summary'
import { INLINE_TEXT_SELECTION } from '../../../platform/text-selection/inline-text-selection'

import { harnessSwitchedWords } from './notices/native-chat-notice-line-text'
import { useSharedNowSnapshot } from '../../../hooks/use-now'
import { intlLocaleFor } from '../../../i18n/ui-intl-locale'
import {
  getNativeChatMessageDay,
  getNativeChatMessageTimeFormatter
} from '#shared/native-chat/transcript/messages/native-chat-message-time'
import { MobileNativeChatBreathing } from './messages/MobileNativeChatBreathing'
import { chatMetaType, TURN_LINE_HEIGHT } from './messages/mobile-native-chat-message-styles'
import type { NativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'

/** A boundary's icon, at the chat's text scale. */
export const DIVIDER_GLYPH = 14
const RULE_WIDTH = 28
const RULE_GAP = 10

/** A boundary in the conversation: a few small words in the middle, as messaging apps mark one. */
export function MobileNativeChatDivider({
  label,
  sub,
  fontScale,
  Icon,
  onPress
}: {
  label: string
  /** A second centred line, for what the boundary cost. */
  sub?: string | null
  fontScale: number
  /** A still icon before the label. */
  Icon?: LucideIcon
  /** Opens the full story in a sheet. */
  onPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const type = chatMetaType(fontScale)
  const grouped = Boolean(sub) || onPress !== undefined
  const line = (
    <View
      style={styles.divider}
      accessibilityRole={grouped ? undefined : 'text'}
      accessibilityLabel={grouped ? undefined : label}
    >
      {Icon ? (
        <Icon size={DIVIDER_GLYPH * fontScale} color={colors.textMuted} strokeWidth={2} />
      ) : null}
      <Text style={[styles.dividerLabel, type, Icon && styles.besideGlyph]}>{label}</Text>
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

/** Where the agent's history was summarized, between two short fading rules as on desktop. One line:
 *  the rules shrink first, then the sizes wrap out of view. Only a failure's sentence may wrap. */
export function MobileNativeChatCompactionMarker({
  label,
  sizes,
  state,
  fontScale
}: {
  label: string
  sizes?: string
  state?: 'running' | 'failed'
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  const failed = state === 'failed'
  const running = state === 'running'
  const type = chatMetaType(fontScale)
  const color = failed ? colors.statusRed : colors.textMuted
  const shimmer = useWorkingShimmer(running, colors.textMuted, colors.textPrimary)
  const Icon = failed ? AlertCircle : Minimize2
  // Holds one line's height at any text size, the system's included.
  const strut = (
    <Text style={type} selectable={false} aria-hidden>
      {'\u200b'}
    </Text>
  )
  const words = (
    <View style={styles.markerLabel}>
      <MobileNativeChatBreathing active={running} style={styles.markerGlyph}>
        {strut}
        <Icon size={DIVIDER_GLYPH * fontScale} color={color} strokeWidth={2} />
      </MobileNativeChatBreathing>
      <Text
        ref={shimmer.ref}
        style={[{ color, flexShrink: 1 }, type, shimmer.style]}
        numberOfLines={failed ? undefined : 1}
      >
        {label}
      </Text>
    </View>
  )
  return (
    <View
      style={[styles.marker, running && styles.live]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={sizes ? `${label} · ${sizes}` : label}
      accessibilityLiveRegion={running ? 'polite' : undefined}
    >
      <View style={styles.markerLine}>
        <FadingRule side="left" failed={failed} />
        {sizes ? (
          <>
            {strut}
            <View style={styles.markerWords}>
              {/* Once the sizes wrap, these take the room they left. */}
              <FadingRule side="left" />
              {words}
              <FadingRule side="right" />
              <Text style={[styles.markerSizes, type]}>{` · ${sizes}`}</Text>
            </View>
          </>
        ) : (
          words
        )}
        <FadingRule side="right" failed={failed} />
      </View>
    </View>
  )
}

/** A short rule beside the marker's words, fading in toward them. */
function FadingRule({
  side,
  failed = false
}: {
  side: 'left' | 'right'
  failed?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.rule}>
      <View
        style={[
          styles.ruleInk,
          side === 'left' ? styles.ruleLeft : styles.ruleRight,
          failed && styles.ruleFailed
        ]}
      >
        <MobileEdgeFade
          edge={side === 'left' ? 'right' : 'left'}
          size={RULE_WIDTH}
          color={failed ? colors.statusRed : colors.textPrimary}
        />
      </View>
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
    return (
      <MobileNativeChatCompactionMarker label={failureText} fontScale={fontScale} state="failed" />
    )
  }
  const label = Object.values(nativeChatCompactionWords(look, t)).filter(Boolean).join(' · ')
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
        accessibilityHint={
          open ? undefined : t('chat.notice.opensDetails', 'Shows the whole notice')
        }
        onPress={() => setOpen(!open)}
        style={styles.divider}
      >
        <View style={styles.rule} />
        <Icon size={14} color={colors.textMuted} />
        <Text style={[styles.dividerLabel, chatMetaType(fontScale), styles.label]}>{label}</Text>
        <View style={styles.rule} />
      </Pressable>
      {details && (
        <View style={styles.details}>
          {provenance ? (
            <Text
              selectable={INLINE_TEXT_SELECTION}
              style={[styles.dividerLabel, chatMetaType(fontScale)]}
            >
              {provenance}
            </Text>
          ) : null}
          {details.before && (
            <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>
              {t('chat.notice.compactionBefore', 'Before · {{countText}} tokens', {
                countText: details.before
              })}
            </Text>
          )}
          {details.after && (
            <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>
              {t('chat.notice.compactionAfter', 'After · {{countText}} tokens', {
                countText: details.after
              })}
            </Text>
          )}
          {details.change && (
            <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>{details.change}</Text>
          )}
          {measurement && (
            <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>{measurement}</Text>
          )}
          {look.summary ? (
            <>
              <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>
                {t('chat.notice.compactionSummary', 'Compaction summary')}
              </Text>
              <Text
                selectable={INLINE_TEXT_SELECTION}
                style={[styles.summary, chatMetaType(fontScale)]}
              >
                {look.summary}
              </Text>
              {look.summaryTruncated && (
                <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>
                  {t(
                    'chat.notice.compactionTruncated',
                    'Only the beginning of the summary was saved.'
                  )}
                </Text>
              )}
            </>
          ) : (
            <Text style={[styles.dividerLabel, chatMetaType(fontScale)]}>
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
      : t('chat.notice.automaticSwitchOnwardMoved', '{{from}} is signed out. Switched to {{to}}', {
          from: look.from,
          to: look.to
        })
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
  const label = [styles.dividerLabel, chatMetaType(fontScale)]
  // Model names truncate so the CLI origin and time stay whole on a narrow phone.
  return (
    <View
      style={[styles.divider, styles.switchDivider]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={words.accessibilityLabel}
    >
      <View style={styles.switchParts}>
        <SwitchAgentIcon agent={look.fromAgent} fontScale={fontScale} />
        <Text style={[label, styles.shrink]} numberOfLines={1}>
          {words.from}
        </Text>
        <Text style={[label, styles.keep]}> → </Text>
        <SwitchAgentIcon agent={look.toAgent} fontScale={fontScale} />
        <Text style={[label, styles.shrink, styles.toLabel]} numberOfLines={1}>
          {words.to}
        </Text>
        {words.viaCli ? <Text style={[label, styles.keep]}> · {words.viaCli}</Text> : null}
        {words.time ? <Text style={[label, styles.keep, styles.time]}> · {words.time}</Text> : null}
      </View>
    </View>
  )
}

function SwitchAgentIcon({
  agent,
  fontScale
}: {
  agent: string
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(mobileNativeChatDividerStylesSheet)
  return isTuiAgent(agent) ? (
    <View style={styles.agentIcon}>
      <MobileAgentIcon agentId={agent} size={DIVIDER_GLYPH * fontScale} />
    </View>
  ) : null
}

export const mobileNativeChatDividerStylesSheet = themedStyleSheet((colors, scheme) => ({
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xsm
  },
  // Live, it holds the live line's 32 pt pitch like the line's other states.
  live: { minHeight: TURN_LINE_HEIGHT },
  boundary: { gap: spacing.xxs },
  label: { flexShrink: 1, textAlign: 'center' },
  details: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.chatPanel },
  summary: { color: colors.textPrimary },
  // Tighter than other dividers so everyday model names fit beside both icons at 390px.
  switchDivider: { gap: spacing.sm },
  dividerLabel: { color: colors.textMuted },
  besideGlyph: { flexShrink: 1, textAlign: 'center' },
  sub: { color: colors.textMuted, textAlign: 'center' },
  switchParts: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  shrink: { flexShrink: 1 },
  keep: { flexShrink: 0 },
  agentIcon: { flexShrink: 0, marginRight: spacing.xxs },
  toLabel: { color: colors.textPrimary, fontWeight: '500' },
  time: { fontVariant: ['tabular-nums'] },
  marker: { justifyContent: 'center' },
  markerLine: { flexDirection: 'row', justifyContent: 'center', overflow: 'hidden' },
  // No height of its own, so sizes that wrap fall outside the line, which clips them.
  markerWords: {
    height: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    flexShrink: 1
  },
  // A failure that wraps keeps its icon on the first line.
  markerLabel: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xsm,
    flexShrink: 1,
    maxWidth: '100%'
  },
  markerGlyph: { flexDirection: 'row', alignItems: 'center' },
  markerSizes: { color: colors.textMuted, flexShrink: 0, fontVariant: ['tabular-nums'] },
  rule: {
    height: 1,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    maxWidth: RULE_WIDTH + RULE_GAP,
    alignSelf: 'center'
  },
  ruleInk: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    overflow: 'hidden',
    opacity: scheme === 'dark' ? 0.15 : 0.25
  },
  ruleLeft: { left: 0, right: RULE_GAP },
  ruleRight: { left: RULE_GAP, right: 0 },
  ruleFailed: { opacity: 0.4 }
}))
