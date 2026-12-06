// What an import brought over (`orca bot import done`), as the desktop's card: each thing made, with Open
// where the phone has its page, what stayed in the old app, and when to turn the paused automations on.
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Check, ChevronRight, CirclePause } from 'lucide-react-native'
import type { BotImportDone } from '../../../../../../src/shared/bots/bot-import-cards'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { useBotPanelOpener } from '../../../../bots/bot-item-open'
import { MobileGoogleSetupOnComputer } from './MobileGoogleSetupCardParts'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ICON_STROKE } from '../../../../ui/icon'

type Created = BotImportDone['created'][number]

// A created thing's row: tall enough to be its own 44 pt target.
const ENTRY_ROW = 'min-h-11 flex-row items-center gap-1'

export function MobileBotImportDoneCard({
  done,
  fontScale
}: {
  done: BotImportDone
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  // As the desktop: soul and memory open in the bot's Settings, where an older host has no panel to open.
  const panel = useBotPanelOpener(done.botId)
  const opener = (entry: Created): (() => void) | null => {
    const kind = entry.kind
    if (kind === 'automations') {
      return host?.openAutomations ?? null
    }
    return (kind === 'soul' || kind === 'memory') && panel
      ? () => panel.open({ settings: kind })
      : null
  }
  const meta = zoomedText('caption', fontScale)
  return (
    <MobileBotCardFrame
      avatar={<Check size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />}
      heading={t('chat.botCards.importDone.heading', 'Import finished')}
      title={t('chat.botCards.importDone.title', '{{name}} came over from {{app}}', {
        name: done.name,
        app: done.app
      })}
      fontScale={fontScale}
    >
      {done.created.map((entry) => {
        const open = opener(entry)
        const text = (
          <View className="min-w-0 flex-1">
            <Text variant="subhead" weight="semibold" style={zoomedText('subhead', fontScale)}>
              {entry.what}
            </Text>
            {entry.detail ? (
              <Text variant="caption" tone="muted" style={meta}>
                {entry.detail}
              </Text>
            ) : null}
          </View>
        )
        return open ? (
          <Pressable
            key={`${entry.kind}:${entry.what}`}
            accessibilityRole="button"
            onPress={open}
            className={ENTRY_ROW}
            style={({ pressed }) => pressed && transcriptPressed}
          >
            {text}
            <Text variant="caption" weight="semibold" style={meta}>
              {t('chat.botCards.importDone.open', 'Open')}
            </Text>
            <ChevronRight size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
          </Pressable>
        ) : (
          <View key={`${entry.kind}:${entry.what}`} className={ENTRY_ROW}>
            {text}
          </View>
        )
      })}
      <MobileBotCardMeta fontScale={fontScale} lines={4}>
        {done.stayed.length
          ? t(
              'chat.botCards.importDone.stayed',
              'Stayed in {{app}}: {{things}}. Nothing in {{app}} was changed.',
              { app: done.app, things: done.stayed.join(', ') }
            )
          : t('chat.botCards.importDone.unchanged', 'Nothing in {{app}} was changed.', {
              app: done.app
            })}
      </MobileBotCardMeta>
      {done.paused ? (
        <View className="flex-row items-start gap-2">
          <CirclePause size={16} color={colors.warningText} strokeWidth={ICON_STROKE} />
          <Text variant="caption" tone="muted" className="flex-1" style={meta}>
            {t(
              'chat.botCards.importDone.paused',
              'Automations are paused so nothing runs twice. Turn them on once the old bot is switched off in {{app}}.',
              { app: done.app }
            )}
          </Text>
        </View>
      ) : null}
      {!panel && done.created.some((entry) => entry.kind === 'soul' || entry.kind === 'memory') ? (
        <MobileGoogleSetupOnComputer
          text={t(
            'chat.botCards.importDone.soulOnComputer',
            'Open the soul and memory in Orca on your computer.'
          )}
          fontScale={fontScale}
        />
      ) : null}
    </MobileBotCardFrame>
  )
}
