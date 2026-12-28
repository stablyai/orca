// Something went wrong or needs a look. With a fix to press it is a card, since the chat waits on you;
// without one it is a line like any other, and only its glyph is coloured. The rest opens on tap.
import type { LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { CHAT_CARD_ICON } from './mobile-native-chat-card-layout'
import { MobileNativeChatCard } from './MobileNativeChatCard'
import type { MobileNativeChatCardAction } from './MobileNativeChatCardButton'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from './MobileNativeChatNotificationRow'

/** Red: it failed and needs you. Amber: it waits on something outside you. Neutral: neither. */
export type MobileNativeChatStatusTone = 'red' | 'amber' | 'neutral'

/** The glyph's ink for a tone; nothing else on a card or a line is coloured. */
export function mobileNativeChatToneInk(
  colors: MobilePalette,
  tone: MobileNativeChatStatusTone
): string {
  return tone === 'red'
    ? colors.statusRed
    : tone === 'amber'
      ? colors.statusAmberText
      : colors.textMuted
}

export type MobileNativeChatStatusCardProps = {
  icon: LucideIcon
  tone: MobileNativeChatStatusTone
  title: string
  /** A few words after the title, e.g. "Quill is paused". */
  meta?: string | null
  /** The one fix, which makes it a card. */
  action?: MobileNativeChatCardAction | null
  /** A way to change it that the chat doesn't wait for: a link at the end of the line. */
  link?: { label: string; onPress: () => void } | null
  trailing?: string | null
  /** Opens the details: the full sentence, the error, more choices. */
  onPress?: () => void
  fontScale: number
  testID?: string
}

export function MobileNativeChatStatusCard({
  icon: Icon,
  tone,
  title,
  meta,
  action,
  link,
  trailing,
  onPress,
  fontScale,
  testID
}: MobileNativeChatStatusCardProps): React.JSX.Element {
  const t = useMobileTranslation()
  const ink = mobileNativeChatToneInk(useMobileColors(), tone)
  const line = <Icon size={NOTIFICATION_MARK} strokeWidth={2} color={ink} />
  return action ? (
    <MobileNativeChatCard
      icon={<Icon size={CHAT_CARD_ICON} strokeWidth={2} color={ink} />}
      title={title}
      text={meta}
      onOpen={onPress}
      onOpenHint={t('common.details', 'Details')}
      later={{ label: title, icon: line }}
      actions={[action]}
      fontScale={fontScale}
      testID={testID}
    />
  ) : (
    <MobileNativeChatNotificationRow
      leading={line}
      title={title}
      preview={meta}
      trailing={trailing}
      action={link}
      onPress={onPress}
      fontScale={fontScale}
      testID={testID}
    />
  )
}
