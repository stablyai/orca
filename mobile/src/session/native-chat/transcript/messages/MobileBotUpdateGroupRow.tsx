import { useContext } from 'react'
import {
  waitRowLabel,
  waitRowState,
  waitRowTime
} from '../../../../../../src/shared/automations/automation-chat-row'
import { sayAutomationRunEnglish } from '../../../../../../src/shared/automations/automation-run-row-words'
import { useNow } from '../../../../hooks/use-now'
import {
  MobileNativeChatBotIdentityContext,
  MobileNativeChatBotWaitsContext
} from '../../mobile-native-chat-bot-identity'
import { Pressable, Text, View, StyleSheet } from 'react-native'
import {
  Bot,
  Brain,
  ChevronRight,
  ListTodo,
  Notebook,
  Send,
  Wrench,
  Zap
} from 'lucide-react-native'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import {
  chatMetaType,
  chatRowType,
  scaledTranscriptGlyphSize,
  TRANSCRIPT_GLYPH_SLOT,
  PREVIEW_MAX_SCALE,
  TRANSCRIPT_TEXT_INDENT,
  TRANSCRIPT_CHEVRON_SIZE
} from './mobile-native-chat-message-styles'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from './mobile-native-chat-activity-join'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'

const icons: Record<NativeChatBotUpdateMark, typeof Bot> = {
  agent: Bot,
  automation: Zap,
  item: ListTodo,
  request: Send,
  memory: Brain,
  context: Notebook,
  tool: Wrench
}

export function MobileBotUpdateGroupRow({
  group,
  open,
  onToggle,
  fontScale
}: {
  group: MobileBotUpdateGroup
  open: boolean
  onToggle: () => void
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const latest = group.updates.at(-1)!
  const bot = useContext(MobileNativeChatBotIdentityContext)
  const waits = useContext(MobileNativeChatBotWaitsContext)
  const now = useNow(
    60_000,
    !latest.savedWaitEnded && latest.automationSaved?.automation.once?.by !== undefined
  )
  const wait = waitRowState(latest, bot?.cancelledWaits, now, waits)
  const time = useMobileNativeChatMessageTimeLabel(
    wait ? waitRowTime(wait, latest.timestamp) : latest.timestamp,
    true
  )
  const { sender, line, mark } = nativeChatBotUpdateLine(latest, t)
  const Icon = icons[mark]
  const preview = (wait ? [waitRowLabel(wait, sayAutomationRunEnglish), sender] : [sender, line])
    .filter(Boolean)
    .join(' · ')
  const count = group.updates.reduce((n, row) => n + 1 + (row.mergedEvents?.length ?? 0), 0)
  const label = t('components.native-chat.botFold.count', '{{count}} updates', { count })
  const words = chatRowType(fontScale)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={[label, !open && preview, time?.full].filter(Boolean).join(', ')}
      onPress={onToggle}
      style={({ pressed }) => [styles.header, pressed && pressedStyle]}
    >
      <View style={styles.icon}>
        <Icon size={scaledTranscriptGlyphSize(fontScale)} color={colors.textMuted} />
      </View>
      <Text numberOfLines={1} style={[styles.title, words]}>
        {label}
      </Text>
      <View style={open ? styles.open : undefined}>
        <ChevronRight size={TRANSCRIPT_CHEVRON_SIZE * fontScale} color={colors.textMuted} />
      </View>
      <Text numberOfLines={1} style={[styles.preview, words]}>
        {open || fontScale >= PREVIEW_MAX_SCALE ? null : preview}
      </Text>
      {time ? <Text style={[styles.time, chatMetaType(fontScale)]}>{time.short}</Text> : null}
    </Pressable>
  )
}

export const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    paddingHorizontal: spacing.lg,
    // A 44 pt target that still lays out on the rows' 32 pt pitch.
    paddingVertical: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP / 2 + spacing.xsm,
    marginVertical: -spacing.xsm,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  icon: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  title: { flexShrink: 1, color: colors.textPrimary, fontWeight: '500' },
  preview: { flex: 1, minWidth: 0, color: colors.textMuted },
  time: { fontVariant: ['tabular-nums'], color: colors.textMuted },
  open: { transform: [{ rotate: '90deg' }] },
  rail: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: spacing.sm,
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.textMuted
  }
}))
