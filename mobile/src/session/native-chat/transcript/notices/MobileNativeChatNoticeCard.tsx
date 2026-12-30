// A notice from Orca or the host. One with a fix is a card, or a line with a small button. Any other is its
// sentence as a line, and only its mark is coloured. Long words clamp to three lines; the whole sentence
// and the host's own words open in a sheet.
import { useState } from 'react'
import { Text, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard } from '../kit/MobileNativeChatCard'
import type { MobileNativeChatCardAction } from '../kit/MobileNativeChatCardButton'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import {
  mobileNativeChatToneInk,
  type MobileNativeChatStatusTone
} from '../kit/MobileNativeChatStatusCard'
import { MobileNativeChatNoticePill } from './MobileNativeChatNoticePill'
import {
  MONO_SIZE,
  scaledType,
  TRANSCRIPT_TEXT_INDENT
} from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatEventSheet } from '../messages/MobileNativeChatEventSheet'
import { MobileNativeChatLongPressContent } from '../message-content/MobileNativeChatLongPressContent'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'

/** Words this short read as a card's heading. */
const HEADING = 44
/** Letters that surely fit one row of a narrow phone, whichever they are and wherever words break. */
const NARROW = 24

/** Whether a line's three rows may cut the words: counted on a narrow phone, wide scripts as two. */
function mayClip(text: string, fontScale: number): boolean {
  const rows = text
    .split('\n')
    .map((part) => part.length + (part.match(/[\u2e80-\uffef]/g)?.length ?? 0))
    .reduce((total, width) => total + Math.max(1, Math.ceil((width * fontScale) / NARROW)), 0)
  return rows > 3
}

type MobileNativeChatNoticeCardProps = {
  icon: LucideIcon
  tone: MobileNativeChatStatusTone
  /** Settled or resolved: a neutral tile and quieter words. */
  muted?: boolean
  text: string
  /** A quiet line under the words: an outcome ("Signed in. Send again.") or why a fix failed. */
  note?: { text: string; icon?: LucideIcon; done?: boolean } | null
  action?: MobileNativeChatCardAction | null
  /** The fix as a small button under the line, or `beside` it, in place of a card. */
  pill?: { label: string; onPress: () => void; disabled?: boolean; beside?: boolean } | null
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
  pill,
  actionNote,
  details,
  fontScale,
  onLongPress
}: MobileNativeChatNoticeCardProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const ink = mobileNativeChatToneInk(useMobileColors(), muted ? 'neutral' : tone)
  // A heading takes no full stop.
  const heading = text.length > HEADING ? text : text.replace(/[.。]$/u, '')
  const line = <Icon size={NOTIFICATION_MARK} strokeWidth={2} color={ink} />
  const show = details || (!action && mayClip(text, fontScale)) ? () => setOpen(true) : undefined
  const words = (
    <MobileNativeChatNotificationRow
      leading={line}
      title={text}
      preview={note?.text}
      dimmed={muted}
      wraps
      onPress={show}
      onLongPress={show ? onLongPress : undefined}
      fontScale={fontScale}
    />
  )
  return (
    <MobileNativeChatLongPressContent onLongPress={onLongPress} style={undefined}>
      {action ? (
        <MobileNativeChatCard
          icon={<Icon size={CHAT_CARD_ICON} strokeWidth={2} color={ink} />}
          title={heading}
          question={text.length > HEADING}
          text={note?.text ?? actionNote}
          onOpen={show}
          onOpenHint={t('pullRequest.markdownBlocks.details', 'Details')}
          later={{ label: heading, icon: line }}
          actions={[action]}
          fontScale={fontScale}
        />
      ) : pill ? (
        <View style={pill.beside && styles.beside}>
          <View style={pill.beside && styles.besideWords}>{words}</View>
          <MobileNativeChatNoticePill
            primary
            label={pill.label}
            disabled={pill.disabled}
            onPress={pill.onPress}
            style={pill.beside ? undefined : styles.under}
          />
        </View>
      ) : (
        words
      )}
      {show ? (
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
    </MobileNativeChatLongPressContent>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  text: { color: colors.textPrimary },
  beside: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  besideWords: { flex: 1, minWidth: 0 },
  under: { alignSelf: 'flex-start', marginStart: TRANSCRIPT_TEXT_INDENT }
}))
