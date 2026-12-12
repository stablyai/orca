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
import { Bot, Brain, ChevronRight, ListTodo, Send, Wrench, Zap } from 'lucide-react-native'
import { nativeChatBotUpdateLine } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import {
  scaledType,
  TEXT_SIZE,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'

const icons = {
  agent: Bot,
  automation: Zap,
  item: ListTodo,
  request: Send,
  memory: Brain,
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
    wait ? waitRowTime(wait, latest.timestamp) : latest.timestamp
  )
  const { sender, line, mark } = nativeChatBotUpdateLine(latest, t)
  const previous = group.updates.findLast((row) => nativeChatBotUpdateLine(row, t).mark !== mark)
  const Back = previous ? icons[nativeChatBotUpdateLine(previous, t).mark] : null
  const Front = icons[mark]
  const preview = (wait ? [waitRowLabel(wait, sayAutomationRunEnglish), sender] : [sender, line])
    .filter(Boolean)
    .join(' · ')
  const count = group.updates.reduce((n, row) => n + 1 + (row.mergedEvents?.length ?? 0), 0)
  const label = t('components.native-chat.botFold.count', '{{count}} updates', { count })
  const meta = scaledType(15, fontScale, 5)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={[label, !open && preview, time?.full].filter(Boolean).join(', ')}
      onPress={onToggle}
      style={({ pressed }) => [styles.header, pressed && pressedStyle]}
    >
      <View style={styles.icons}>
        {Back ? <Back size={16} color={colors.textMuted} style={styles.back} /> : null}
        <Front size={18} color={colors.textSecondary} style={Back ? styles.front : undefined} />
      </View>
      <View style={styles.words}>
        <Text style={[styles.title, scaledType(TEXT_SIZE, fontScale, 5)]}>{label}</Text>
        {!open && preview ? (
          <Text numberOfLines={1} style={[styles.preview, meta]}>
            {preview}
          </Text>
        ) : null}
      </View>
      {time ? <Text style={[styles.time, meta]}>{time.short}</Text> : null}
      <ChevronRight size={16} color={colors.textMuted} style={open ? styles.open : undefined} />
    </Pressable>
  )
}

export const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  icons: {
    width: TRANSCRIPT_GLYPH_SLOT,
    height: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  back: { position: 'absolute', top: 0, left: 0 },
  front: { position: 'absolute', bottom: 0, right: 0, backgroundColor: colors.chatCanvas },
  words: { flex: 1, minWidth: 0, gap: spacing.xxs },
  title: { color: colors.chatForegroundStrong },
  preview: { color: colors.textSecondary },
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
