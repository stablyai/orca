// As the desktop's GhSignedOutLine: the one line a GitHub surface adds while gh is signed out on the
// computer the bot runs on.
import { MobileSourceCopyButton } from '../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { scaledType } from '../../session/native-chat/transcript/messages/mobile-native-chat-message-styles'
import { Text } from '../../ui/components/Text'
import { cn, Text as CssText, View } from '../../ui/primitives'
const GH_AUTH_LOGIN = 'gh auth login'
// Paper caption (12/16), at the chat's font scale.
const CAPTION_SIZE = 12

/** `card`: a chat card's meta line at the chat's font scale; otherwise a settings page's note. */
export function MobileGhSignedOutLine({
  host,
  card
}: {
  /** The computer's name: on the phone, "this computer" would be the phone. */
  host: string
  card?: { fontScale: number }
}): React.JSX.Element {
  const t = useMobileTranslation()
  const line = t(
    'bots.github.ghSignedOut.line',
    'gh is signed out on {{host}}. Run gh auth login there.',
    {
      host
    }
  )
  return (
    <View className={cn('flex-row items-center gap-1.5', !card && 'px-4 pt-2')}>
      <View className="size-1.5 rounded-full bg-warning" />
      {card ? (
        <CssText
          className="shrink text-muted-foreground"
          style={scaledType(CAPTION_SIZE, card.fontScale, 4)}
        >
          {line}
        </CssText>
      ) : (
        <Text variant="footnote" tone="muted" className="shrink">
          {line}
        </Text>
      )}
      <MobileSourceCopyButton
        text={GH_AUTH_LOGIN}
        accessibilityLabel={t('bots.github.ghSignedOut.copy', 'Copy {{text}}', {
          text: GH_AUTH_LOGIN
        })}
      />
    </View>
  )
}
