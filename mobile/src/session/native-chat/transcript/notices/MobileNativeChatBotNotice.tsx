// A bot's own notes in its chat: soul and memory changes as capsules apart from its words, and a
// look or tidy-up that switched itself off as a card that opens the setting.
import { Brain, EyeOff, Sparkles } from 'lucide-react-native'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useBotPanelOpener } from '../../../../bots/bot-item-open'
import type { SettingsRootPage } from '../../../../bots/MobileBotSettingsRoot'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatCapsule, MobileNativeChatCapsules } from '../kit/MobileNativeChatCapsule'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'

/** The bot note this row draws, or null when the notice is something else. */
export function mobileNativeChatIsBotNotice(notice: NativeChatTextBlock): boolean {
  return Boolean(notice.botContext || notice.tidyUp || notice.lookAroundOff || notice.tidyUpOff)
}

function contextWords(change: 'soul' | 'memory', t: Translate): string {
  return change === 'soul'
    ? t('chat.botContext.soul', 'Updated soul applied')
    : t('chat.botContext.memory', 'Memory edited outside this chat')
}

export function MobileNativeChatBotNotice({
  notice,
  fontScale
}: {
  notice: NativeChatTextBlock
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const botId =
    notice.botContext?.botId ??
    notice.tidyUp?.botId ??
    notice.lookAroundOff?.botId ??
    notice.tidyUpOff?.botId
  const opener = useBotPanelOpener(botId)
  const openSettings = (page: SettingsRootPage) =>
    opener ? () => opener.open({ settings: page, only: true }) : undefined
  if (notice.botContext) {
    return (
      <MobileNativeChatCapsules>
        {notice.botContext.changed.map((change) => (
          <MobileNativeChatCapsule
            key={change}
            icon={change === 'soul' ? Sparkles : Brain}
            label={contextWords(change, t)}
            onPress={openSettings(change)}
            fontScale={fontScale}
          />
        ))}
      </MobileNativeChatCapsules>
    )
  }
  if (notice.tidyUp) {
    return (
      <MobileNativeChatCapsules>
        <MobileNativeChatCapsule
          icon={Brain}
          label={`${t('chat.tidyUp.tidiedMemory', 'Tidied memory')} · ${t('chat.tidyUp.changes', '{{count}} changes', { count: notice.tidyUp.changes, defaultValue_one: '{{count}} change' })}`}
          onPress={openSettings('tidy-up')}
          fontScale={fontScale}
        />
      </MobileNativeChatCapsules>
    )
  }
  const off = notice.lookAroundOff ?? notice.tidyUpOff
  if (!off) {
    return null
  }
  const look = notice.lookAroundOff !== undefined
  return (
    <MobileNativeChatStatusCard
      icon={look ? EyeOff : Brain}
      tone="neutral"
      title={
        look
          ? t('chat.lookAroundOff.title', 'Look around is off')
          : t('chat.tidyUpOff.title', 'Tidy-up is off')
      }
      meta={
        look
          ? t('chat.lookAroundOff.meta', 'The last {{count}} looks failed', {
              count: off.count,
              defaultValue_one: 'The last look failed'
            })
          : t('chat.tidyUpOff.meta', 'The last {{count}} tidy-ups failed', {
              count: off.count,
              defaultValue_one: 'The last tidy-up failed'
            })
      }
      action={
        opener
          ? {
              label: t('chat.botNotice.settings', 'Settings'),
              onPress: () => opener.open({ settings: look ? 'look-around' : 'tidy-up', only: true })
            }
          : null
      }
      fontScale={fontScale}
    />
  )
}
