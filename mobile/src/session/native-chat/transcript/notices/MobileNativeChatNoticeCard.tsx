// A notice from Orca or the host as a card: a tinted tile, the sentence, and at most one fix under it,
// all on one column. Long words clamp to three lines; the whole sentence and the host's own words open
// in a sheet.
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronRight, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatCardButton,
  type MobileNativeChatCardAction
} from '../kit/MobileNativeChatCardButton'
import {
  mobileNativeChatToneTile,
  type MobileNativeChatStatusTone
} from '../kit/MobileNativeChatStatusCard'
import { MONO_SIZE, scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatEventSheet } from '../messages/MobileNativeChatEventSheet'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'

const TILE = 30
const SHOWN_LINES = 3

export type MobileNativeChatNoticeCardProps = {
  icon: LucideIcon
  tone: MobileNativeChatStatusTone
  /** Settled or resolved: a neutral tile and quieter words. */
  muted?: boolean
  text: string
  /** A quiet line under the words: an outcome ("Signed in. Send again.") or why a fix failed. */
  note?: { text: string; icon?: LucideIcon; done?: boolean } | null
  action?: MobileNativeChatCardAction | null
  /** Beside the action, e.g. the site it opens. */
  actionNote?: string | null
  /** The host's own words, as code in the card's sheet. */
  details?: string | null
  fontScale: number
  onLongPress?: () => void
}

export function MobileNativeChatNoticeCard({
  icon: Icon,
  tone,
  muted = false,
  text,
  note,
  action,
  actionNote,
  details,
  fontScale,
  onLongPress
}: MobileNativeChatNoticeCardProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [heights, setHeights] = useState({ whole: 0, shown: 0 })
  const opens = Boolean(details) || heights.whole > heights.shown + 1
  const { ink, tile } = mobileNativeChatToneTile(colors, muted ? 'neutral' : tone)
  const lineHeight = 21 * fontScale
  const tileLift = Math.max(0, (lineHeight - TILE) / 2)
  const words = { fontSize: 15 * fontScale, lineHeight }
  const NoteIcon = note?.icon
  return (
    <View style={[styles.card, pressed && styles.pressed]}>
      {opens ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={text}
          accessibilityHint={t('chat.notice.opensDetails', 'Shows the whole notice')}
          onPress={() => setOpen(true)}
          onLongPress={onLongPress}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          style={styles.toggle}
        />
      ) : null}
      {/* The tile centres on the first line, whatever the text size. */}
      <View
        pointerEvents="none"
        style={[styles.tile, { backgroundColor: tile, marginTop: tileLift }]}
      >
        <Icon size={16 * Math.min(fontScale, 1.3)} strokeWidth={2.2} color={ink} />
      </View>
      <View
        pointerEvents="box-none"
        style={[styles.words, { paddingTop: Math.max(0, (TILE - lineHeight) / 2) }]}
      >
        <View
          pointerEvents={opens ? 'none' : 'auto'}
          accessibilityElementsHidden={opens}
          importantForAccessibility={opens ? 'no-hide-descendants' : 'auto'}
        >
          <Text
            selectable={!opens && INLINE_TEXT_SELECTION}
            numberOfLines={SHOWN_LINES}
            onLayout={(event) => {
              const shown = event.nativeEvent.layout.height
              setHeights((was) => (was.shown === shown ? was : { ...was, shown }))
            }}
            style={[styles.text, muted && styles.quiet, words]}
          >
            {text}
          </Text>
          {/* Unclamped and unseen: taller than the shown words means they were cut. */}
          <Text
            aria-hidden
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            onLayout={(event) => {
              const whole = event.nativeEvent.layout.height
              setHeights((was) => (was.whole === whole ? was : { ...was, whole }))
            }}
            style={[styles.text, styles.measure, words]}
          >
            {text}
          </Text>
        </View>
        {note ? (
          <View pointerEvents="none" style={styles.note}>
            {NoteIcon ? (
              <NoteIcon
                size={14 * Math.min(fontScale, 1.3)}
                strokeWidth={2.4}
                color={note.done ? colors.statusGreen : colors.textSecondary}
              />
            ) : null}
            <Text style={[styles.quiet, scaledType(13, fontScale, 5)]}>{note.text}</Text>
          </View>
        ) : null}
        {action ? (
          <View pointerEvents="box-none" style={styles.actionRow}>
            <MobileNativeChatCardButton action={action} />
            {actionNote ? (
              <Text
                pointerEvents="none"
                numberOfLines={1}
                style={[styles.actionNote, scaledType(13, fontScale, 5)]}
              >
                {actionNote}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
      {opens && !action ? (
        <View pointerEvents="none" style={[styles.chevron, { marginTop: tileLift }]}>
          <ChevronRight size={16} strokeWidth={2} color={colors.textMuted} />
        </View>
      ) : null}
      {opens ? (
        <MobileNativeChatEventSheet
          visible={open}
          onClose={() => setOpen(false)}
          title={t('pullRequest.markdownBlocks.details', 'Details')}
        >
          <Text
            selectable={INLINE_TEXT_SELECTION}
            style={[styles.text, scaledType(16, fontScale, 6)]}
          >
            {text}
          </Text>
          {details ? (
            <View style={toolStyles.codeBox}>
              <Text
                selectable={INLINE_TEXT_SELECTION}
                style={[toolStyles.codeText, scaledType(MONO_SIZE, fontScale)]}
              >
                {details}
              </Text>
            </View>
          ) : null}
        </MobileNativeChatEventSheet>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingLeft: spacing.md,
    paddingRight: 14,
    borderRadius: radii.surface,
    backgroundColor: colors.chatPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  pressed: { opacity: feedback.pressedOpacity },
  toggle: { ...StyleSheet.absoluteFill, borderRadius: radii.surface },
  tile: {
    width: TILE,
    height: TILE,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  words: { flex: 1, minWidth: 0 },
  text: { color: colors.textPrimary },
  quiet: { color: colors.textSecondary },
  chevron: { height: TILE, marginLeft: -spacing.xs, justifyContent: 'center' },
  measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    marginTop: spacing.xs
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md,
    rowGap: spacing.xs,
    marginTop: spacing.md
  },
  actionNote: { flexShrink: 1, color: colors.textMuted }
}))
